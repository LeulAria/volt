/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentPullRequests.css';
import { $, addDisposableListener, append, EventHelper } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ITreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IVoltPrRepo, IVoltPullRequest, VoltPrState } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IVoltQueryCache, IVoltQueryHandle } from '../../../../services/voltRuntime/browser/queryCache.js';
import { IVoltProject, IVoltProjectsService } from '../../../voltProjects/common/projects.js';
import { compilePrSearch, IPrSearch, IPrSearchHit, rankBySearch } from '../../common/agentPullRequestSearch.js';
import { prInvolvement } from '../../common/agentPullRequests.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { AGENT_HEADER_SEARCH_PATH } from '../chrome/agentTitlebarHeader.js';
import { showVoltMenu } from '../ui/menu/voltMenu.js';
import { OPEN_PULL_REQUESTS_PAGE_COMMAND_ID } from './agentPullRequestCommands.js';
import { PR_STATE_LABELS } from './agentPullRequestFilterMenu.js';
import { IAgentPullRequestService } from './agentPullRequestService.js';
import { fullListQuery, lineIcon, paintMatches, repoQuery, StateFilter } from './agentPullRequestsViewPane.js';
import { onDidChangePullRequestsPageFolder, pullRequestsPageFolder, requestPullRequestsPageOpen } from './agentPullRequestsViewState.js';
import { ago, avatar, iconSpan, prStateIcon } from './agentPullRequestUi.js';

/** Per window: each window keeps the filter it was left with. */
const FILTER_KEY = 'volt.home.pullRequests.filter';
/** Read at most this many projects' pull requests, like the page's repository picker. */
const MAX_PROJECTS = 24;

const STATES: readonly VoltPrState[] = ['open', 'draft', 'merged', 'closed'];
const DEFAULT_STATES: readonly VoltPrState[] = ['open', 'draft'];

export type SectionPrInvolvement = 'mine' | 'review' | 'agents';
const INVOLVEMENT: readonly SectionPrInvolvement[] = ['mine', 'review', 'agents'];

const INVOLVEMENT_LABELS: Record<SectionPrInvolvement, string> = {
	mine: localize('voltPrSection.mine', "Mine"),
	review: localize('voltPrSection.review', "Review Requested"),
	agents: localize('voltPrSection.agents', "Created by Agents"),
};

const INVOLVEMENT_ICONS: Record<SectionPrInvolvement, ThemeIcon> = {
	mine: Codicon.account,
	review: Codicon.eye,
	agents: Codicon.commentDiscussion,
};

/** What the section shows. Empty sets mean all; states start at Open and Draft. */
export interface ISectionPrFilter {
	readonly states: Set<VoltPrState>;
	readonly involvement: Set<SectionPrInvolvement>;
	/** Project folders left in; empty is every project. */
	readonly repos: Set<string>;
	/** Repository rows the user folded. */
	readonly collapsed: Set<string>;
}

export function newSectionPrFilter(): ISectionPrFilter {
	return { states: new Set(DEFAULT_STATES), involvement: new Set(), repos: new Set(), collapsed: new Set() };
}

export function parseSectionPrFilter(raw: string | undefined): ISectionPrFilter {
	const filter = newSectionPrFilter();
	if (!raw) {
		return filter;
	}
	try {
		const data = JSON.parse(raw) as Record<string, unknown>;
		const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
		if (Array.isArray(data.states)) {
			filter.states.clear();
			for (const state of strings(data.states)) {
				if ((STATES as readonly string[]).includes(state)) {
					filter.states.add(state as VoltPrState);
				}
			}
		}
		for (const value of strings(data.involvement)) {
			if ((INVOLVEMENT as readonly string[]).includes(value)) {
				filter.involvement.add(value as SectionPrInvolvement);
			}
		}
		strings(data.repos).forEach(folder => filter.repos.add(folder));
		strings(data.collapsed).forEach(folder => filter.collapsed.add(folder));
	} catch {
		// A broken value starts over.
	}
	return filter;
}

export function serializeSectionPrFilter(filter: ISectionPrFilter): string {
	return JSON.stringify({ states: [...filter.states], involvement: [...filter.involvement], repos: [...filter.repos], collapsed: [...filter.collapsed] });
}

/** Filters set beyond the default (Open and Draft, everyone, every repository). */
export function sectionPrFilterCount(filter: ISectionPrFilter): number {
	const statesDefault = filter.states.size === DEFAULT_STATES.length && DEFAULT_STATES.every(state => filter.states.has(state));
	return (statesDefault ? 0 : 1) + filter.involvement.size + (filter.repos.size ? 1 : 0);
}

/** Which list to read for the states asked for: open (with drafts), closed (with merged) or both. */
export function sectionListState(states: ReadonlySet<VoltPrState>): StateFilter {
	if (!states.size) {
		return 'all';
	}
	const open = states.has('open') || states.has('draft');
	const closed = states.has('merged') || states.has('closed');
	return open && closed ? 'all' : open ? 'open' : 'closed';
}

export function matchesSectionPrFilter(pr: IVoltPullRequest, filter: ISectionPrFilter, linked: boolean): boolean {
	if (filter.states.size && !filter.states.has(pr.state)) {
		return false;
	}
	if (!filter.involvement.size) {
		return true;
	}
	const involvement = prInvolvement(pr);
	return (filter.involvement.has('mine') && involvement === 'authored')
		|| (filter.involvement.has('review') && involvement === 'reviewRequested')
		|| (filter.involvement.has('agents') && linked);
}

interface IRepoNode {
	readonly kind: 'repo';
	readonly id: string;
	readonly project: IVoltProject;
	/** Pull requests shown under it; undefined while they are read. */
	readonly count: number | undefined;
	readonly note: string | undefined;
}

interface IPrNode {
	readonly kind: 'pr';
	readonly id: string;
	readonly project: IVoltProject;
	readonly pr: IVoltPullRequest;
	readonly hit: IPrSearchHit | undefined;
}

type SectionNode = IRepoNode | IPrNode;

interface IRepoTemplate {
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly state: HTMLElement;
}

interface IPrTemplate {
	readonly glyph: HTMLElement;
	readonly title: HTMLElement;
	readonly number: HTMLElement;
	readonly avatar: HTMLElement;
	readonly author: HTMLElement;
	readonly branch: HTMLElement;
	readonly age: HTMLElement;
}

class Delegate implements IListVirtualDelegate<SectionNode> {
	getHeight(node: SectionNode): number {
		return node.kind === 'repo' ? 28 : 40;
	}
	getTemplateId(node: SectionNode): string {
		return node.kind;
	}
}

class RepoRenderer implements ITreeRenderer<SectionNode, void, IRepoTemplate> {
	readonly templateId = 'repo';
	renderTemplate(row: HTMLElement): IRepoTemplate {
		row.classList.add('volt-agent-home-section-row', 'volt-prs-section-repo');
		return { icon: append(row, $('span.icon')), name: append(row, $('span.name')), state: append(row, $('span.state')) };
	}
	renderElement(node: ITreeNode<SectionNode, void>, _index: number, template: IRepoTemplate): void {
		const element = node.element as IRepoNode;
		template.icon.replaceChildren(renderIcon(Codicon.repo));
		template.name.textContent = element.project.name;
		template.state.replaceChildren();
		if (element.note) {
			template.state.textContent = element.note;
		} else if (element.count === undefined) {
			template.state.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
		} else {
			template.state.textContent = String(element.count);
		}
	}
	disposeTemplate(): void { }
}

class PrRenderer implements ITreeRenderer<SectionNode, void, IPrTemplate> {
	readonly templateId = 'pr';
	renderTemplate(row: HTMLElement): IPrTemplate {
		row.classList.add('volt-prs-section-pr');
		const glyph = append(row, $('.glyph'));
		const lines = append(row, $('.lines'));
		const line1 = append(lines, $('.line'));
		const title = append(line1, $('span.title'));
		const number = append(line1, $('span.number'));
		const line2 = append(lines, $('.line.sub'));
		const avatarHost = append(line2, $('span.avatar'));
		const author = append(line2, $('span.author'));
		const branch = append(line2, $('span.branch'));
		const age = append(line2, $('span.age'));
		return { glyph, title, number, avatar: avatarHost, author, branch, age };
	}
	renderElement(node: ITreeNode<SectionNode, void>, _index: number, t: IPrTemplate): void {
		const { pr, hit } = node.element as IPrNode;
		t.glyph.replaceChildren();
		iconSpan(t.glyph, prStateIcon(pr.state), `state-${pr.state}`);
		paintMatches(t.title, pr.title, hit?.title);
		paintMatches(t.number, `#${pr.number}`, hit?.number);
		t.avatar.replaceChildren();
		avatar(t.avatar, pr.author.login, pr.author.avatarUrl, 14);
		paintMatches(t.author, pr.author.login, hit?.author);
		paintMatches(t.branch, pr.headRefName, hit?.branch);
		t.age.textContent = ago(pr.updatedAt);
	}
	disposeTemplate(): void { }
}

interface IProjectWatch {
	readonly store: DisposableStore;
	readonly repo: IVoltQueryHandle<IVoltPrRepo | null>;
	readonly listStore: DisposableStore;
	list: IVoltQueryHandle<readonly IVoltPullRequest[]> | undefined;
	listKey: string | undefined;
}

/**
 * The agent sidebar's Pull Requests section: a search and a filter over every project's pull
 * requests, then a tree of the projects with their pull requests under them. Picking a project
 * shows it on the Pull Requests page; picking a pull request opens it there.
 */
export class AgentPullRequestsSectionList extends Disposable {

	private readonly root: HTMLElement;
	private readonly searchBox: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly filterButton: HTMLElement;
	private readonly filterBadge: HTMLElement;
	private readonly treeHost: HTMLElement;
	private readonly emptyEl: HTMLElement;
	private readonly emptyText: HTMLElement;
	private readonly tree: WorkbenchObjectTree<SectionNode, void>;
	private readonly filter: ISectionPrFilter;
	private search: IPrSearch = compilePrSearch('');
	private readonly watches = new Map<string, IProjectWatch>();
	private projectsShown: IVoltProject[] = [];
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 0));
	private size = { height: 0, width: 0 };

	constructor(
		parent: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@IVoltQueryCache private readonly cache: IVoltQueryCache,
		@IVoltProjectsService private readonly projects: IVoltProjectsService,
		@IStorageService private readonly storage: IStorageService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.filter = parseSectionPrFilter(this.storage.get(FILTER_KEY, StorageScope.WORKSPACE));
		this.root = append(parent, $('.volt-prs-section'));

		const toolbar = append(this.root, $('.volt-prs-section-toolbar'));
		this.searchBox = append(toolbar, $('.volt-prs-section-search'));
		append(this.searchBox, $('span.glass')).appendChild(lineIcon(parent.ownerDocument, [AGENT_HEADER_SEARCH_PATH], 14));
		const input = this.searchInput = append(this.searchBox, $('input')) as HTMLInputElement;
		input.type = 'text';
		input.spellcheck = false;
		input.autocomplete = 'off';
		input.placeholder = localize('voltPrSection.search', "Search pull requests");
		input.setAttribute('aria-label', localize('voltPrSection.searchAria', "Search pull requests by title, number, branch or author"));
		this._register(addDisposableListener(input, 'input', () => this.applySearch()));
		this._register(addDisposableListener(input, 'keydown', e => {
			if (e.key === 'Escape' && input.value) {
				EventHelper.stop(e, true);
				input.value = '';
				this.applySearch();
			} else if (e.key === 'ArrowDown') {
				EventHelper.stop(e, true);
				this.tree.domFocus();
				if (!this.tree.getFocus().length) {
					this.tree.focusFirst();
				}
			} else if (e.key === 'Enter') {
				EventHelper.stop(e, true);
				const first = this.firstPr();
				if (first) {
					this.openPr(first);
				}
			}
		}));
		const clear = append(this.searchBox, $('button.clear')) as HTMLButtonElement;
		clear.type = 'button';
		clear.appendChild(renderIcon(Codicon.close));
		const clearLabel = localize('voltPrSection.clearSearch', "Clear Search");
		clear.setAttribute('aria-label', clearLabel);
		setAgentTooltip(clear, clearLabel, 'Escape');
		this._register(addDisposableListener(clear, 'click', e => {
			EventHelper.stop(e, true);
			input.value = '';
			this.applySearch();
			input.focus();
		}));

		const filterButton = this._register(createVoltButton(toolbar, 'outline', { supportIcons: true }));
		filterButton.label = `$(${Codicon.filter.id})`;
		this.filterButton = filterButton.element;
		this.filterButton.classList.add('volt-prs-section-filter');
		this.filterBadge = append(this.filterButton, $('span.badge'));
		const filterLabel = localize('voltPrSection.filter', "Filter Pull Requests");
		this.filterButton.setAttribute('aria-label', filterLabel);
		setAgentTooltip(this.filterButton, filterLabel);
		this._register(filterButton.onDidClick(() => this.openFilterMenu()));

		this.treeHost = append(this.root, $('.volt-agent-home-section-list.volt-prs-section-tree'));
		this.tree = this._register(instantiationService.createInstance(WorkbenchObjectTree<SectionNode, void>, 'VoltAgentHomePullRequests', this.treeHost, new Delegate(), [new RepoRenderer(), new PrRenderer()], {
			identityProvider: { getId: (node: SectionNode) => node.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getAriaLabel: (node: SectionNode) => node.kind === 'repo'
					? `${node.project.name}, ${node.project.uri.fsPath}`
					: `#${node.pr.number} ${node.pr.title}, ${PR_STATE_LABELS[node.pr.state]}, ${node.pr.author.login}, ${node.pr.headRefName}`,
				getWidgetAriaLabel: () => localize('voltPrSection.aria', "Pull Requests"),
			},
		}));
		this._register(this.tree.onDidOpen(e => {
			const node = e.element;
			if (node?.kind === 'repo') {
				void this.commandService.executeCommand(OPEN_PULL_REQUESTS_PAGE_COMMAND_ID, { folder: node.project.uri.fsPath });
			} else if (node?.kind === 'pr') {
				this.openPr(node);
			}
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const node = e.node.element;
			// Folds made while searching or filtering are the tree's own, not the user's choice.
			if (node?.kind === 'repo' && this.search.empty && !this.filterActive()) {
				if (e.node.collapsed) {
					this.filter.collapsed.add(node.project.uri.fsPath);
				} else {
					this.filter.collapsed.delete(node.project.uri.fsPath);
				}
				this.store();
			}
		}));

		this.emptyEl = append(this.root, $('.volt-prs-section-empty.hidden'));
		this.emptyText = append(this.emptyEl, $('.text'));
		const clearFilters = this._register(createVoltButton(this.emptyEl, 'outline', { supportIcons: true }));
		clearFilters.label = `$(${Codicon.clearAll.id}) ${localize('voltPrSection.clearFilters', "Clear Filters")}`;
		this._register(clearFilters.onDidClick(() => this.clearFilters()));

		this._register(this.projects.onDidChange(() => this.syncProjects()));
		this._register(this.pullRequests.onDidChange(() => this.repaint.schedule()));
		this._register(onDidChangePullRequestsPageFolder(() => this.select()));
		this._register({ dispose: () => this.unwatchAll() });
		this._register({ dispose: () => this.root.remove() });
		this.syncProjects();
	}

	layout(height: number, width: number): void {
		this.size = { height, width };
		this.tree.layout(Math.max(0, height - this.toolbarHeight()), width);
	}

	focus(): void {
		this.searchInput.focus();
	}

	private toolbarHeight(): number {
		return (this.root.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0;
	}

	private filterActive(): boolean {
		return sectionPrFilterCount(this.filter) > 0;
	}

	private store(): void {
		this.storage.store(FILTER_KEY, serializeSectionPrFilter(this.filter), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	//#region Data

	private syncProjects(): void {
		this.projectsShown = this.projects.list().filter(project => project.uri.scheme === 'file' && project.state.kind !== 'cloning').slice(0, MAX_PROJECTS);
		const folders = new Set(this.projectsShown.map(project => project.uri.fsPath));
		for (const [folder, watch] of this.watches) {
			if (!folders.has(folder)) {
				watch.store.dispose();
				this.watches.delete(folder);
			}
		}
		for (const project of this.projectsShown) {
			const folder = project.uri.fsPath;
			if (!this.watches.has(folder)) {
				const store = new DisposableStore();
				const repo = store.add(this.cache.watch(repoQuery(this.pullRequests, folder)));
				const watch: IProjectWatch = { store, repo, listStore: store.add(new DisposableStore()), list: undefined, listKey: undefined };
				store.add(repo.onDidChange(() => {
					this.syncList(watch);
					this.repaint.schedule();
				}));
				this.watches.set(folder, watch);
			}
		}
		this.syncLists();
	}

	private syncLists(): void {
		for (const watch of this.watches.values()) {
			this.syncList(watch);
		}
		this.repaint.schedule();
	}

	/** Watches the list the filter's states need, for a GitHub repository. */
	private syncList(watch: IProjectWatch): void {
		const repo = watch.repo.state.data;
		const state = sectionListState(this.filter.states);
		const key = repo?.provider === 'github' ? `${repo.host}/${repo.owner}/${repo.name}:${state}`.toLowerCase() : undefined;
		if (key === watch.listKey) {
			return;
		}
		watch.listStore.clear();
		watch.list = undefined;
		watch.listKey = key;
		if (repo && key) {
			const list = watch.list = watch.listStore.add(this.cache.watch(fullListQuery(this.pullRequests, repo, state)));
			watch.listStore.add(list.onDidChange(() => this.repaint.schedule()));
		}
	}

	private unwatchAll(): void {
		for (const watch of this.watches.values()) {
			watch.store.dispose();
		}
		this.watches.clear();
	}

	//#endregion

	//#region Painting

	private paint(): void {
		const searching = !this.search.empty;
		const filtering = this.filterActive();
		const elements: ITreeElement<SectionNode>[] = [];
		let prCount = 0;
		for (const project of this.projectsShown) {
			const folder = project.uri.fsPath;
			if (this.filter.repos.size && !this.filter.repos.has(folder)) {
				continue;
			}
			const watch = this.watches.get(folder);
			const repoState = watch?.repo.state;
			const repo = repoState?.data;
			let note: string | undefined;
			let prs: IPrNode[] = [];
			let count: number | undefined;
			if (repoState && repoState.updatedAt !== undefined && !repo) {
				note = localize('voltPrSection.noRemote', "No remote");
			} else if (repo && repo.provider !== 'github') {
				note = localize('voltPrSection.unsupported', "Not GitHub");
			} else if (watch?.list?.state.error && !watch.list.state.data) {
				note = localize('voltPrSection.error', "Can't read");
			} else if (watch?.list?.state.data) {
				const shown = watch.list.state.data.filter(pr => matchesSectionPrFilter(pr, this.filter, this.pullRequests.sessionsFor(pr.key).length > 0));
				const ranked = searching
					? rankBySearch(shown, this.search, pr => pr).map(({ item, hit }) => ({ pr: item, hit }))
					: [...shown].sort((a, b) => b.updatedAt - a.updatedAt).map(pr => ({ pr, hit: undefined }));
				prs = ranked.map(({ pr, hit }) => ({ kind: 'pr', id: `pr:${folder}:${pr.key}`, project, pr, hit }));
				count = prs.length;
			}
			// Searching or filtering leaves out the projects with nothing to show.
			if ((searching || filtering) && !prs.length) {
				continue;
			}
			prCount += prs.length;
			elements.push({
				element: { kind: 'repo', id: `repo:${folder}`, project, count, note },
				collapsible: prs.length > 0,
				collapsed: !searching && !filtering && this.filter.collapsed.has(folder),
				children: prs.map(element => ({ element })),
			});
		}
		this.tree.setChildren(null, elements);
		const loading = [...this.watches.values()].some(watch => watch.repo.state.fetching || watch.list?.state.fetching);
		const nothing = (searching || filtering) && !prCount && !loading;
		this.treeHost.classList.toggle('hidden', nothing || (!elements.length && !this.projectsShown.length));
		this.emptyEl.classList.toggle('hidden', !nothing && !!this.projectsShown.length);
		this.emptyEl.classList.toggle('no-projects', !this.projectsShown.length);
		const query = this.searchInput.value.trim();
		this.emptyText.textContent = !this.projectsShown.length
			? localize('voltPrSection.noProjects', "No projects")
			: query
				? localize('voltPrSection.noMatchQuery', "No pull requests match \"{0}\".", query)
				: localize('voltPrSection.noMatch', "No pull requests match these filters.");
		this.paintFilterButton();
		this.select();
		this.layout(this.size.height, this.size.width);
	}

	private paintFilterButton(): void {
		const count = sectionPrFilterCount(this.filter);
		this.filterButton.classList.toggle('active', count > 0);
		this.filterBadge.textContent = count ? String(count) : '';
	}

	/** The project the page shows stays selected while no pull request row is. */
	private select(): void {
		const folder = pullRequestsPageFolder();
		const selected = this.tree.getSelection()[0];
		if (selected?.kind === 'pr' || !folder) {
			return;
		}
		const id = `repo:${folder}`;
		const node = this.tree.getNode(null).children.find(child => child.element?.id === id)?.element;
		this.tree.setSelection(node ? [node] : []);
	}

	private firstPr(): IPrNode | undefined {
		for (const repo of this.tree.getNode(null).children) {
			const pr = repo.children[0]?.element;
			if (pr?.kind === 'pr') {
				return pr;
			}
		}
		return undefined;
	}

	//#endregion

	//#region Actions

	private openPr(node: IPrNode): void {
		const folder = node.project.uri.fsPath;
		requestPullRequestsPageOpen(folder, node.pr.number);
		void this.commandService.executeCommand(OPEN_PULL_REQUESTS_PAGE_COMMAND_ID, { folder });
	}

	private applySearch(): void {
		const query = this.searchInput.value;
		const search = compilePrSearch(query);
		this.searchBox.classList.toggle('has-value', !!query);
		if (search.error) {
			return;
		}
		this.search = search;
		this.paint();
	}

	private clearFilters(): void {
		const fresh = newSectionPrFilter();
		this.filter.states.clear();
		fresh.states.forEach(state => this.filter.states.add(state));
		this.filter.involvement.clear();
		this.filter.repos.clear();
		this.store();
		this.searchInput.value = '';
		this.searchBox.classList.remove('has-value');
		this.search = compilePrSearch('');
		this.syncLists();
		this.paint();
	}

	private openFilterMenu(): void {
		type Pick = { readonly kind: 'state'; readonly value: VoltPrState } | { readonly kind: 'involvement'; readonly value: SectionPrInvolvement } | { readonly kind: 'repo'; readonly value: string } | { readonly kind: 'reset' };
		const anchor = this.filterButton;
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			gap: 6,
			width: 240,
			maxListHeight: 520,
			ariaLabel: localize('voltPrSection.filter', "Filter Pull Requests"),
			sections: () => [
				{
					id: 'state', title: localize('voltPrSection.state', "State"),
					items: STATES.map(value => ({ id: value, label: PR_STATE_LABELS[value], icon: prStateIcon(value), checked: this.filter.states.has(value), keepOpen: true, data: { kind: 'state', value } satisfies Pick })),
				},
				{
					id: 'involvement', title: localize('voltPrSection.involvement', "Involvement"),
					items: INVOLVEMENT.map(value => ({ id: value, label: INVOLVEMENT_LABELS[value], icon: INVOLVEMENT_ICONS[value], checked: this.filter.involvement.has(value), keepOpen: true, data: { kind: 'involvement', value } satisfies Pick })),
				},
				{
					id: 'repo', title: localize('voltPrSection.repository', "Repository"),
					emptyMessage: localize('voltPrSection.noProjects', "No projects"),
					items: this.projectsShown.map(project => ({ id: project.uri.fsPath, label: project.name, icon: Codicon.repo, checked: this.filter.repos.has(project.uri.fsPath), keepOpen: true, data: { kind: 'repo', value: project.uri.fsPath } satisfies Pick })),
				},
				...(this.filterActive() ? [{ id: 'reset', items: [{ id: 'reset', label: localize('voltPrSection.clearFilters', "Clear Filters"), icon: Codicon.clearAll, keepOpen: true, data: { kind: 'reset' } satisfies Pick }] }] : []),
			],
			onPick: item => {
				const pick = item.data;
				const toggle = <T>(set: Set<T>, value: T) => set.has(value) ? set.delete(value) : set.add(value);
				switch (pick.kind) {
					case 'state': toggle(this.filter.states, pick.value); break;
					case 'involvement': toggle(this.filter.involvement, pick.value); break;
					case 'repo': toggle(this.filter.repos, pick.value); break;
					case 'reset': this.clearFilters(); handle.refresh(); return;
				}
				this.store();
				this.syncLists();
				handle.refresh();
			},
			onHide: () => anchor.classList.remove('open'),
		});
	}

	//#endregion
}
