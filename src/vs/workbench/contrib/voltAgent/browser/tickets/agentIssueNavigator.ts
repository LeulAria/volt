/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentIssueNavigator.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ITreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { VoltTicketProvider, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerConnection, IVoltTrackerGrouping, VOLT_TRACKER_SHAPES, VoltTrackerGroupingKind } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { IAgentTicketService } from './agentTicketService.js';
import { trackerConnectionLabel } from './agentTrackerConnect.js';
import { trackerIcon } from './agentTrackerIcons.js';
import { IAgentTrackerService, IIssueScope, issueScopeId, ITrackerPinnedContainer, PICK_TRACKER_CONTAINERS_COMMAND_ID } from './agentTrackers.js';

const ROW_HEIGHT = 22;
const TABS_HEIGHT = 30;
/** The scope and unfolded nodes last used in each connection, so a tab comes back where it was left. */
const STATE_KEY = 'volt.tickets.navigator';

type NavKind = 'mine' | 'volt' | 'container' | 'backlog' | 'section' | 'grouping' | 'past' | 'choose' | 'problem';

interface INavNode {
	readonly id: string;
	readonly kind: NavKind;
	readonly label: string;
	readonly icon?: ThemeIcon;
	/** Muted text after the label: a key, a date range. */
	readonly detail?: string;
	readonly badge?: string;
	readonly scope?: IIssueScope;
	readonly container?: ITrackerPinnedContainer;
	readonly groupingKind?: VoltTrackerGroupingKind;
}

interface INavTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly detail: HTMLElement;
	readonly badge: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

interface INavActions {
	refresh(node: INavNode): void;
	unpin(node: INavNode): void;
}

class NavDelegate implements IListVirtualDelegate<INavNode> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return NavRenderer.ID;
	}
}

class NavRenderer implements ITreeRenderer<INavNode, void, INavTemplate> {
	static readonly ID = 'voltIssueNav';
	readonly templateId = NavRenderer.ID;

	constructor(private readonly actions: INavActions) { }

	renderTemplate(container: HTMLElement): INavTemplate {
		const row = append(container, $('.volt-issue-nav-row'));
		return {
			row,
			icon: append(row, $('span.volt-issue-nav-icon')),
			label: append(row, $('span.volt-issue-nav-label')),
			detail: append(row, $('span.volt-issue-nav-detail')),
			badge: append(row, $('span.volt-issue-nav-badge')),
			actions: append(row, $('.volt-issue-nav-actions')),
			store: new DisposableStore(),
		};
	}

	renderElement(element: ITreeNode<INavNode, void>, _index: number, t: INavTemplate): void {
		const node = element.element;
		t.store.clear();
		t.row.className = `volt-issue-nav-row kind-${node.kind}`;
		t.icon.replaceChildren();
		t.icon.hidden = !node.icon;
		if (node.icon) {
			t.icon.appendChild(renderIcon(node.icon));
		}
		t.label.textContent = node.label;
		t.detail.textContent = node.detail ?? '';
		t.badge.textContent = node.badge ?? '';
		t.badge.hidden = !node.badge;
		clearNode(t.actions);
		if (node.kind === 'container') {
			this.action(t, Codicon.refresh, localize('voltIssueNav.refresh', "Refresh"), () => this.actions.refresh(node));
			this.action(t, Codicon.close, localize('voltIssueNav.unpin', "Remove from Issues (only hides it in Volt)"), () => this.actions.unpin(node));
		} else if (node.kind === 'problem') {
			this.action(t, Codicon.refresh, localize('voltIssueNav.retry', "Retry"), () => this.actions.refresh(node));
		}
	}

	private action(t: INavTemplate, icon: ThemeIcon, label: string, run: () => void): void {
		const el = append(t.actions, $('span.volt-issue-nav-action'));
		el.setAttribute('role', 'button');
		el.setAttribute('aria-label', label);
		el.appendChild(renderIcon(icon));
		setAgentTooltip(el, label);
		for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
			t.store.add(addDisposableListener(el, type, e => e.stopPropagation()));
		}
		t.store.add(addDisposableListener(el, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			run();
		}));
	}

	disposeElement(_element: ITreeNode<INavNode, void>, _index: number, t: INavTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: INavTemplate): void {
		t.store.dispose();
	}
}

function containerIcon(provider: VoltTicketProvider): ThemeIcon {
	switch (provider) {
		case 'github': return Codicon.repo;
		case 'gitlab': return Codicon.repo;
		case 'linear': return Codicon.organization;
		case 'jira': return Codicon.project;
		case 'trello': return Codicon.layout;
		case 'sentry': return Codicon.project;
		case 'asana': return Codicon.project;
		case 'clickup': return Codicon.listUnordered;
		case 'shortcut': return Codicon.organization;
		case 'youtrack': return Codicon.project;
		case 'merge': return Codicon.folder;
	}
}

function groupingIcon(kind: VoltTrackerGroupingKind): ThemeIcon {
	switch (kind) {
		case 'epic': return Codicon.zap;
		case 'sprint':
		case 'cycle':
		case 'iteration': return Codicon.history;
		case 'milestone': return Codicon.milestone;
		case 'project': return Codicon.project;
		case 'list': return Codicon.listUnordered;
	}
}

function dateRange(grouping: IVoltTrackerGrouping): string {
	const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	if (grouping.startsAt && grouping.endsAt) {
		return `${day(grouping.startsAt)} \u2013 ${day(grouping.endsAt)}`;
	}
	if (grouping.endsAt) {
		return day(grouping.endsAt);
	}
	return typeof grouping.progress === 'number' ? `${Math.round(grouping.progress * 100)}%` : '';
}

interface INavState {
	readonly scope?: string;
	readonly collapsed?: readonly string[];
}

/**
 * The explorer's left side: which tracker (tabs, only when more than one is connected), then that
 * tracker's own hierarchy as a tree. The levels are the tracker's, in its words and nesting: a
 * level it lacks is not drawn, and a grouping kind that answers empty for a container (no scrum
 * board, a tier without epics) shows no section. Selecting a row names the issues the page lists.
 */
export class AgentIssueNavigator extends Disposable {

	private readonly _onDidChangeScope = this._register(new Emitter<IIssueScope | undefined>());
	readonly onDidChangeScope = this._onDidChangeScope.event;

	private readonly tabs: HTMLElement;
	private readonly treeHost: HTMLElement;
	private readonly tree: WorkbenchObjectTree<INavNode>;
	private readonly repaint = this._register(new RunOnceScheduler(() => this.paint(), 50));
	private readonly problems = new Map<string, string>();
	private readonly loading = new Set<string>();
	private current: IIssueScope | undefined;
	private width = 0;
	private height = 0;

	constructor(
		parent: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();
		const root = append(parent, $('.volt-issue-nav'));
		this.tabs = append(root, $('.volt-issue-nav-tabs'));
		this.tabs.setAttribute('role', 'tablist');
		this.tabs.setAttribute('aria-label', localize('voltIssueNav.tabsAria', "Issue trackers"));
		this.treeHost = append(root, $('.volt-issue-nav-tree'));
		this.tree = this._register(instantiationService.createInstance(WorkbenchObjectTree<INavNode>, 'VoltIssueNavigator', this.treeHost, new NavDelegate(), [new NavRenderer({
			refresh: node => this.refresh(node),
			unpin: node => node.container && this.unpin(node.container),
		})], {
			identityProvider: { getId: (node: INavNode) => node.id },
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltIssueNav.aria', "Issue navigator"),
				getAriaLabel: (node: INavNode) => [node.label, node.detail, node.badge].filter(Boolean).join(', '),
			},
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (node: INavNode) => node.label },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			hideTwistiesOfChildlessElements: true,
			renderIndentGuides: RenderIndentGuides.None,
			expandOnlyOnTwistieClick: (node: INavNode) => node.kind === 'container',
			indent: 10,
			findWidgetEnabled: false,
			paddingBottom: 8,
		}));
		this._register(this.tree.onDidOpen(e => {
			const node = e.element;
			if (node?.scope) {
				this.setScope(node.scope, true);
			} else if (node?.kind === 'choose') {
				void this.commandService.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, this.connection()?.id);
			}
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const node = e.node.element;
			if (node && (node.kind === 'container' || node.kind === 'past')) {
				this.saveCollapsed(node.id, e.node.collapsed);
				if (!e.node.collapsed && node.container) {
					this.load(node.container, false);
				}
			}
		}));
		this._register(this.tree.onContextMenu(e => e.element && this.menu(e.element, e.anchor instanceof HTMLElement ? e.anchor : this.treeHost)));
		this._register(this.trackers.onDidChangeConnections(() => this.repaint.schedule()));
		this._register(this.trackers.onDidChangePinned(() => this.repaint.schedule()));
		this._register(this.tickets.onDidChange(() => this.repaint.schedule()));
		void this.trackers.whenReady.then(() => this.paint());
		this.paint();
	}

	get scope(): IIssueScope | undefined {
		return this.current;
	}

	select(scope: IIssueScope): void {
		if (this.trackers.connection(scope.connectionId)) {
			this.trackers.activeConnectionId = scope.connectionId;
		}
		this.setScope(scope, true);
		this.paint();
	}

	focus(): void {
		this.tree.domFocus();
	}

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		const tabs = this.trackers.connections.length > 1 ? TABS_HEIGHT : 0;
		this.treeHost.style.height = `${Math.max(0, height - tabs)}px`;
		this.tree.layout(Math.max(0, height - tabs), width);
	}

	/** Reads the active scope's place again (the pane header's Refresh). */
	refreshAll(): void {
		const connection = this.connection();
		if (connection) {
			for (const container of this.trackers.pinned(connection.id)) {
				this.load(container, true);
			}
		}
	}

	//#region State

	private connection(): IVoltTrackerConnection | undefined {
		const connections = this.trackers.connections;
		return connections.find(item => item.id === this.trackers.activeConnectionId) ?? connections[0];
	}

	private state(connectionId: string): INavState {
		try {
			const all = JSON.parse(this.storageService.get(STATE_KEY, StorageScope.PROFILE, '{}')) as Record<string, INavState>;
			return all[connectionId] ?? {};
		} catch {
			return {};
		}
	}

	private saveState(connectionId: string, change: INavState): void {
		let all: Record<string, INavState> = {};
		try {
			all = JSON.parse(this.storageService.get(STATE_KEY, StorageScope.PROFILE, '{}')) as Record<string, INavState>;
		} catch {
			// Start over.
		}
		all[connectionId] = { ...all[connectionId], ...change };
		this.storageService.store(STATE_KEY, JSON.stringify(all), StorageScope.PROFILE, StorageTarget.USER);
	}

	private saveCollapsed(id: string, collapsed: boolean): void {
		const connection = this.connection();
		if (!connection) {
			return;
		}
		// Containers start unfolded and "Past" folded: only the exceptions are kept.
		const flipped = new Set(this.state(connection.id).collapsed ?? []);
		const exception = id.endsWith('|past') ? !collapsed : collapsed;
		if (exception) {
			flipped.add(id);
		} else {
			flipped.delete(id);
		}
		this.saveState(connection.id, { collapsed: [...flipped] });
	}

	private setScope(scope: IIssueScope | undefined, remember: boolean): void {
		const changed = (scope ? issueScopeId(scope) : '') !== (this.current ? issueScopeId(this.current) : '');
		this.current = scope;
		if (scope && remember) {
			this.saveState(scope.connectionId, { scope: issueScopeId(scope) });
		}
		if (changed) {
			this._onDidChangeScope.fire(scope);
		}
	}

	//#endregion

	//#region Tabs

	private paintTabs(active: IVoltTrackerConnection | undefined): void {
		const connections = this.trackers.connections;
		clearNode(this.tabs);
		// One tracker needs no switcher: its projects show directly.
		this.tabs.hidden = connections.length < 2;
		if (connections.length < 2) {
			return;
		}
		connections.forEach((connection, index) => {
			const selected = connection.id === active?.id;
			const tab = append(this.tabs, $(`button.volt-issue-nav-tab${selected ? '.active' : ''}`)) as HTMLButtonElement;
			tab.type = 'button';
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(selected));
			tab.tabIndex = selected ? 0 : -1;
			tab.appendChild(trackerIcon(connection.provider));
			append(tab, $('span')).textContent = trackerConnectionLabel(connection, connections);
			if (connection.health !== 'ok' && connection.health !== 'unknown') {
				append(tab, $('span.volt-issue-nav-tab-warn'));
				setAgentTooltip(tab, connection.problem ?? localize('voltIssueNav.tabProblem', "This connection needs attention"));
			}
			tab.addEventListener('click', () => this.switchTo(connection.id));
			tab.addEventListener('keydown', e => {
				const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
				if (step) {
					e.preventDefault();
					this.switchTo(connections[(index + step + connections.length) % connections.length].id, true);
				}
			});
		});
	}

	private switchTo(connectionId: string, focusTab = false): void {
		if (this.trackers.activeConnectionId === connectionId && this.connection()?.id === connectionId) {
			return;
		}
		this.trackers.activeConnectionId = connectionId;
		this.paint();
		if (focusTab) {
			(this.tabs.querySelector('.volt-issue-nav-tab.active') as HTMLElement | null)?.focus();
		}
	}

	//#endregion

	//#region Tree

	private paint(): void {
		const connection = this.connection();
		this.paintTabs(connection);
		this.layout(this.width, this.height);
		if (!connection) {
			this.tree.setChildren(null, []);
			this.setScope(undefined, false);
			return;
		}
		const shape = VOLT_TRACKER_SHAPES[connection.provider];
		const state = this.state(connection.id);
		const flipped = new Set(state.collapsed ?? []);
		const nodes = new Map<string, INavNode>();
		const leaf = (node: INavNode): ITreeElement<INavNode> => {
			nodes.set(node.id, node);
			return { element: node };
		};
		const base = { connectionId: connection.id };
		const mine: IIssueScope = { ...base, kind: 'mine', label: localize('voltIssueNav.mine', "My Issues"), trail: [] };
		const volt: IIssueScope = { ...base, kind: 'volt', label: localize('voltIssueNav.volt', "In Volt"), trail: [] };
		const inVolt = new Set(this.tickets.knownProjectTickets.flatMap(project => project.tickets).filter(ticket => this.tickets.sessionsFor(ticket.key).length).map(ticket => ticket.key)).size;
		const children: ITreeElement<INavNode>[] = [
			leaf({ id: issueScopeId(mine), kind: 'mine', label: mine.label, icon: Codicon.account, scope: mine }),
			leaf({ id: issueScopeId(volt), kind: 'volt', label: volt.label, icon: Codicon.commentDiscussion, scope: volt, ...(inVolt ? { badge: String(inVolt) } : {}) }),
		];
		const pinned = this.trackers.pinned(connection.id);
		for (const container of pinned) {
			const trail = [container.name];
			const scope: IIssueScope = { ...base, kind: 'container', container, label: container.name, trail: [] };
			const node: INavNode = { id: issueScopeId(scope), kind: 'container', label: container.name, icon: containerIcon(connection.provider), scope, container, ...(container.key && container.key !== container.name ? { detail: container.key } : {}) };
			nodes.set(node.id, node);
			const inside: ITreeElement<INavNode>[] = [];
			// In the tracker's own nesting order, and only the kinds this container has.
			for (const level of shape.groupings.filter(item => container.groupingKinds.includes(item.kind))) {
				const key = `${connection.id}|${container.id}|${level.kind}`;
				const problem = this.problems.get(key);
				if (problem) {
					inside.push(leaf({ id: `${key}|problem`, kind: 'problem', label: problem, icon: Codicon.warning, container, groupingKind: level.kind }));
					continue;
				}
				const known = this.trackers.knownGroupings(connection.id, container.id, level.kind);
				if (!known?.length) {
					continue;
				}
				if (level.kind === 'sprint' || level.kind === 'cycle' || level.kind === 'iteration') {
					const backlog: IIssueScope = { ...base, kind: 'backlog', container, backlogOf: level.kind, label: localize('voltIssueNav.backlog', "Backlog"), trail };
					inside.push(leaf({ id: issueScopeId(backlog), kind: 'backlog', label: backlog.label, icon: Codicon.inbox, scope: backlog }));
				}
				const item = (grouping: IVoltTrackerGrouping): ITreeElement<INavNode> => {
					const groupingScope: IIssueScope = { ...base, kind: 'grouping', container, grouping, label: grouping.name, trail };
					const detail = dateRange(grouping);
					return leaf({
						id: issueScopeId(groupingScope), kind: 'grouping', label: grouping.name, icon: groupingIcon(grouping.kind), scope: groupingScope,
						...(detail ? { detail } : {}),
						...(grouping.phase === 'current' && (level.kind === 'sprint' || level.kind === 'cycle' || level.kind === 'iteration') ? { badge: localize('voltIssueNav.current', "Current") } : {}),
					});
				};
				const live = known.filter(grouping => grouping.phase !== 'past');
				const past = known.filter(grouping => grouping.phase === 'past');
				const section: INavNode = { id: `${key}|section`, kind: 'section', label: level.plural };
				nodes.set(section.id, section);
				const pastNode: INavNode = { id: `${key}|past`, kind: 'past', label: localize('voltIssueNav.past', "Past"), badge: String(past.length) };
				nodes.set(pastNode.id, pastNode);
				inside.push({
					element: section,
					collapsible: false,
					children: [...live.map(item), ...(past.length ? [{ element: pastNode, collapsible: true, collapsed: !flipped.has(pastNode.id), children: past.map(item) }] : [])],
				});
			}
			const collapsed = flipped.has(node.id);
			children.push({ element: node, collapsible: true, collapsed, children: inside });
			if (!collapsed) {
				this.load(container, false);
			}
		}
		if (!pinned.length) {
			children.push(leaf({ id: `${connection.id}|choose`, kind: 'choose', label: localize('voltIssueNav.choose', "Choose {0}", shape.container.plural.toLowerCase()), icon: Codicon.add }));
		}
		this.tree.setChildren(null, children);

		// The place last used in this tracker; the same kind of place after a tab switch; else its first.
		const wanted = this.current?.connectionId === connection.id ? issueScopeId(this.current) : state.scope;
		const next = (wanted ? nodes.get(wanted) : undefined)
			?? (this.current && (this.current.kind === 'mine' || this.current.kind === 'volt') ? [...nodes.values()].find(node => node.kind === this.current!.kind) : undefined)
			?? nodes.get(issueScopeId(mine));
		if (next?.scope) {
			this.setScope(next.scope, false);
			if (this.tree.hasElement(next)) {
				this.tree.setSelection([next]);
				if (!this.tree.getFocus().length) {
					this.tree.setFocus([next]);
				}
			}
		}
	}

	/** Reads a container's groupings: what is known shows at once, the answer repaints. */
	private load(container: ITrackerPinnedContainer, force: boolean): void {
		const connection = this.connection();
		if (!connection) {
			return;
		}
		for (const kind of container.groupingKinds) {
			const key = `${connection.id}|${container.id}|${kind}`;
			if (this.loading.has(key) || (!force && (this.problems.has(key) || this.trackers.knownGroupings(connection.id, container.id, kind)))) {
				continue;
			}
			this.loading.add(key);
			this.problems.delete(key);
			this.trackers.groupings(connection.id, container.id, kind, force).then(() => undefined, err => this.problems.set(key, voltTicketErrorMessage(err))).finally(() => {
				this.loading.delete(key);
				this.repaint.schedule();
			});
		}
	}

	private refresh(node: INavNode): void {
		if (node.container) {
			if (node.groupingKind) {
				this.problems.delete(`${this.connection()?.id}|${node.container.id}|${node.groupingKind}`);
			}
			this.load(node.container, true);
		}
	}

	private unpin(container: ITrackerPinnedContainer): void {
		const connection = this.connection();
		if (connection) {
			this.trackers.setPinned(connection.id, this.trackers.pinned(connection.id).filter(item => item.id !== container.id));
		}
	}

	private menu(node: INavNode, anchor: HTMLElement): void {
		const connection = this.connection();
		if (!connection || node.kind !== 'container' || !node.container) {
			return;
		}
		type Pick = 'refresh' | 'remove' | 'choose' | 'open';
		const container = node.container;
		const item = (id: Pick, label: string, icon: ThemeIcon): IVoltMenuItem<Pick> => ({ id, label, icon, data: id });
		const url = (container as { readonly url?: string }).url;
		showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			ariaLabel: container.name,
			width: 230,
			sections: [
				{ id: 'read', items: [item('refresh', localize('voltIssueNav.refresh', "Refresh"), Codicon.refresh), ...(url ? [item('open', localize('voltIssueNav.openExternal', "Open in Tracker"), Codicon.linkExternal)] : [])] },
				{ id: 'pins', items: [item('choose', localize('voltIssueNav.chooseMore', "Choose {0}", VOLT_TRACKER_SHAPES[connection.provider].container.plural), Codicon.listSelection), item('remove', localize('voltIssueNav.remove', "Remove from Issues"), Codicon.close)] },
			],
			onPick: picked => {
				switch (picked.data) {
					case 'refresh': this.load(container, true); break;
					case 'remove': this.unpin(container); break;
					case 'choose': void this.commandService.executeCommand(PICK_TRACKER_CONTAINERS_COMMAND_ID, connection.id); break;
					case 'open': void this.openerService.open(URI.parse(url!), { openExternal: true }); break;
				}
			},
		});
	}

	//#endregion
}
