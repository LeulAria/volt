/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getWindow, isHTMLElement, isMouseEvent } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ITableColumn, ITableRenderer, ITableVirtualDelegate } from '../../../../../base/browser/ui/table/table.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchTable } from '../../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { TICKET_WORKFLOW_STAGES } from '../../common/agentTickets.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltMenuHandle, IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { drawGlyph, drawPriority, IFleetIssue, issueFace, issueMeta, issueNow, issuePlace, priorityRank, rowDate, stageName } from './agentFleetIssueModel.js';
import { trackerIcon } from './agentTrackerIcons.js';

/**
 * The Issues tab's Table view: one issue a row, a column per property (title, status, priority,
 * repository, assignee, agent, updated). A header opens its menu: sort either way or hide the
 * column; the Columns menu in the bar brings hidden ones back. The footer counts the rows.
 * Clicking a row shows it in the side panel, Enter or a double click opens its page.
 */

const ROW_HEIGHT = 36;
const HEADER_HEIGHT = 34;
const PREFS_KEY = 'volt.fleet.issues.table';

export type FleetIssueColumnId = 'title' | 'status' | 'priority' | 'place' | 'assignee' | 'agent' | 'updated';
type SortDirection = 'asc' | 'desc';

interface ITablePrefs {
	readonly hidden?: readonly FleetIssueColumnId[];
	readonly sort?: { readonly column: FleetIssueColumnId; readonly direction: SortDirection };
}

interface IColumnSpec {
	readonly id: FleetIssueColumnId;
	readonly label: string;
	readonly icon: ThemeIcon;
	readonly weight: number;
	readonly minimumWidth: number;
	readonly maximumWidth?: number;
	/** The title is always shown. */
	readonly fixed?: boolean;
	readonly render: (cell: HTMLElement, issue: IFleetIssue, now: number) => void;
	readonly compare: (a: IFleetIssue, b: IFleetIssue) => number;
	/** A click on the cell changes this field in place. */
	readonly edit?: 'priority' | 'assignee';
}

export interface IFleetIssueTableHost {
	/** The row the keyboard or a click is on. */
	select(issue: IFleetIssue): void;
	/** A plain click: show it in the side panel. */
	peek(issue: IFleetIssue): void;
	/** Enter or a double click: its page. */
	open(issue: IFleetIssue): void;
	menu(issues: readonly IFleetIssue[], anchor: HTMLElement): void;
	/** A click on a priority or assignee cell: its picker drops down under the cell. */
	edit(issue: IFleetIssue, field: 'priority' | 'assignee', anchor: HTMLElement): void;
}

function text(cell: HTMLElement, value: string, muted = false): HTMLElement {
	const span = append(cell, $('span.text'));
	span.textContent = value;
	span.classList.toggle('muted', muted);
	return span;
}

/** The tracker's status as GitHub colours it: open green, started blue, done purple, not planned grey. */
function statusDot(issue: IFleetIssue): HTMLElement {
	const category = issue.tracker?.status.category ?? issue.state;
	const notPlanned = category === 'canceled' || /not planned/i.test(issue.stateName);
	return $(`span.volt-fit-dot.${notPlanned ? 'not-planned' : `state-${category}`}`);
}

function columns(): readonly IColumnSpec[] {
	return [
		{
			id: 'title', label: localize('voltFleetIssueTable.title', "Issue"), icon: Codicon.symbolText, weight: 4, minimumWidth: 220, fixed: true,
			render: (cell, issue) => {
				const glyph = append(cell, $('span'));
				drawGlyph(glyph, issue.workflow.stage, issue.workflow.wait);
				glyph.title = stageName(issue.workflow.stage);
				const title = text(cell, issue.title);
				title.classList.add('title');
				title.title = issue.title;
				append(cell, $('span.key')).textContent = issue.label;
			},
			compare: (a, b) => a.title.localeCompare(b.title),
		},
		{
			id: 'status', label: localize('voltFleetIssueTable.status', "Status"), icon: Codicon.circleLarge, weight: 1.3, minimumWidth: 96,
			render: (cell, issue) => {
				cell.appendChild(statusDot(issue));
				text(cell, issue.stateName);
			},
			compare: (a, b) => a.stateName.localeCompare(b.stateName),
		},
		{
			id: 'priority', label: localize('voltFleetIssueTable.priority', "Priority"), icon: Codicon.flame, weight: 1.1, minimumWidth: 90, edit: 'priority',
			render: (cell, issue) => {
				const priority = issue.priority;
				drawPriority(append(cell, $('span')), priority?.rank, priority?.name);
				if (priority?.rank === undefined) {
					// Says what a click does only while the pointer is on the row.
					text(cell, localize('voltFleetIssueTable.setPriority', "Set priority"), true).classList.add('hint');
					return;
				}
				text(cell, priority.name);
			},
			compare: (a, b) => priorityRank(a) - priorityRank(b),
		},
		{
			id: 'place', label: localize('voltFleetIssueTable.place', "Repository"), icon: Codicon.repo, weight: 1.6, minimumWidth: 110,
			render: (cell, issue) => {
				const place = issuePlace(issue);
				cell.appendChild(trackerIcon(issue.ref.provider));
				const label = text(cell, place?.label ?? '\u2014', !place);
				label.title = place?.label ?? '';
			},
			compare: (a, b) => (issuePlace(a)?.label ?? '').localeCompare(issuePlace(b)?.label ?? ''),
		},
		{
			id: 'assignee', label: localize('voltFleetIssueTable.assignee', "Assignee"), icon: Codicon.account, weight: 1.4, minimumWidth: 110, edit: 'assignee',
			render: (cell, issue) => {
				const [first, ...rest] = issue.assignees;
				if (!first) {
					cell.appendChild(renderIcon(Codicon.account)).classList.add('muted');
					text(cell, localize('voltFleetIssueTable.nobody', "Unassigned"), true);
					return;
				}
				cell.appendChild(issueFace(first, issue));
				text(cell, first).title = issue.assignees.join(', ');
				if (rest.length) {
					append(cell, $('span.more')).textContent = `+${rest.length}`;
				}
			},
			compare: (a, b) => (a.assignees[0] ?? '\uffff').localeCompare(b.assignees[0] ?? '\uffff'),
		},
		{
			id: 'agent', label: localize('voltFleetIssueTable.agent', "Agent"), icon: Codicon.hubot, weight: 1.4, minimumWidth: 110,
			render: (cell, issue, now) => {
				const state = issueNow(issue, now);
				if (state) {
					const pill = append(cell, $(`span.volt-fit-now.${state.tone}`));
					pill.textContent = state.text;
					pill.title = issueMeta(issue, now);
				} else {
					text(cell, issue.chats.length ? stageName(issue.workflow.stage) : localize('voltFleetIssueTable.noAgent', "No agent yet"), true);
				}
			},
			compare: (a, b) => TICKET_WORKFLOW_STAGES.indexOf(b.workflow.stage) - TICKET_WORKFLOW_STAGES.indexOf(a.workflow.stage),
		},
		{
			id: 'updated', label: localize('voltFleetIssueTable.updated', "Updated"), icon: Codicon.calendar, weight: 0.9, minimumWidth: 76, maximumWidth: 140,
			render: (cell, issue, now) => {
				text(cell, rowDate(issue.updatedAt, now), true);
			},
			compare: (a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0),
		},
	];
}

interface ICellTemplate {
	readonly cell: HTMLElement;
	readonly store: DisposableStore;
	issue: IFleetIssue | undefined;
}

class CellRenderer implements ITableRenderer<IFleetIssue, ICellTemplate> {
	constructor(
		readonly templateId: string,
		private readonly spec: IColumnSpec,
		private readonly onArm: () => void,
		private readonly onEdit: (issue: IFleetIssue, field: 'priority' | 'assignee', anchor: HTMLElement) => void,
	) { }

	renderTemplate(container: HTMLElement): ICellTemplate {
		const cell = append(container, $(`.volt-fit-cell.col-${this.spec.id}`));
		const template: ICellTemplate = { cell, store: new DisposableStore(), issue: undefined };
		const field = this.spec.edit;
		if (field) {
			cell.classList.add('editable');
			// The row may select on the press already: say before then that this press edits.
			template.store.add(addDisposableListener(cell, EventType.MOUSE_DOWN, e => {
				if (e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
					this.onArm();
				}
			}));
			template.store.add(addDisposableListener(cell, EventType.CLICK, e => {
				// Plain clicks only: Shift and Cmd still gather rows.
				if (!template.issue || e.shiftKey || e.metaKey || e.ctrlKey) {
					return;
				}
				this.onEdit(template.issue, field, cell);
			}));
		}
		return template;
	}

	renderElement(issue: IFleetIssue, _index: number, t: ICellTemplate): void {
		t.issue = issue;
		clearNode(t.cell);
		this.spec.render(t.cell, issue, Date.now());
		t.cell.parentElement?.parentElement?.classList.toggle('done', issue.workflow.stage === 'done');
	}

	disposeTemplate(t: ICellTemplate): void {
		t.store.dispose();
	}
}

export class AgentFleetIssueTable extends Disposable {

	readonly element: HTMLElement;
	private readonly host: HTMLElement;
	private readonly footer: HTMLElement;
	private readonly count: HTMLElement;
	private readonly sortNote: HTMLElement;
	private readonly table = this._register(new MutableDisposable<WorkbenchTable<IFleetIssue>>());
	private readonly tableStore = this._register(new DisposableStore());
	private readonly headerMenu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private readonly specs = columns();
	private prefs: ITablePrefs;
	private rows: readonly IFleetIssue[] = [];
	/** The issues as the tab sorts them, before a column sort. */
	private source: readonly IFleetIssue[] = [];
	private total = 0;
	private height = 0;
	private width = 0;
	/** An editable cell was just clicked: its picker opens instead of the side panel. */
	private editing = false;

	constructor(
		parent: HTMLElement,
		private readonly hostActions: IFleetIssueTableHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.prefs = this.readPrefs();
		this.element = append(parent, $('.volt-fleet-issues-table'));
		this.host = append(this.element, $('.host'));
		this.footer = append(this.element, $('.volt-fit-footer'));
		const countCell = append(this.footer, $('span.count-cell'));
		append(countCell, $('span.muted')).textContent = localize('voltFleetIssueTable.count', "Count");
		this.count = append(countCell, $('span.count'));
		append(this.footer, $('span.spacer'));
		this.sortNote = append(this.footer, $('span.sort-note'));
		this.build();
	}

	get visibleColumns(): readonly IColumnSpec[] {
		const hidden = new Set(this.prefs.hidden ?? []);
		return this.specs.filter(spec => spec.fixed || !hidden.has(spec.id));
	}

	/** The rows in the order the table shows them: J/K and the issue page's "3 / 7" follow it. */
	get order(): readonly IFleetIssue[] {
		return this.rows;
	}

	private build(): void {
		this.tableStore.clear();
		this.table.clear();
		clearNode(this.host);
		const shown = this.visibleColumns;
		const delegate: ITableVirtualDelegate<IFleetIssue> = { headerRowHeight: HEADER_HEIGHT, getHeight: () => ROW_HEIGHT };
		const tableColumns: ITableColumn<IFleetIssue, IFleetIssue>[] = shown.map(spec => ({
			label: spec.label,
			weight: spec.weight,
			minimumWidth: spec.minimumWidth,
			...(spec.maximumWidth ? { maximumWidth: spec.maximumWidth } : {}),
			templateId: `voltFleetIssueCell-${spec.id}`,
			project: (row: IFleetIssue) => row,
		}));
		const table = this.instantiationService.createInstance(WorkbenchTable<IFleetIssue>, 'VoltFleetIssueTable', this.host, delegate, tableColumns, shown.map(spec => new CellRenderer(`voltFleetIssueCell-${spec.id}`, spec, () => this.armEdit(), (issue, field, anchor) => this.editCell(issue, field, anchor))), {
			identityProvider: { getId: (issue: IFleetIssue) => issue.key },
			multipleSelectionSupport: true,
			horizontalScrolling: false,
			openOnSingleClick: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetIssueTable.aria', "Issues"),
				getAriaLabel: (issue: IFleetIssue) => [issue.label, issue.title, issue.stateName, issueMeta(issue, Date.now())].join(', '),
			},
		});
		this.table.value = table;
		const store = this.tableStore;
		store.add(table.onDidChangeFocus(e => e.elements[0] && this.hostActions.select(e.elements[0])));
		store.add(table.onDidChangeSelection(e => {
			const event = e.browserEvent;
			// A click on a priority or assignee cell changes that field; the side panel stays as it is.
			if (e.elements.length === 1 && isMouseEvent(event) && !event.shiftKey && !event.metaKey && !event.ctrlKey && !this.editing) {
				this.hostActions.peek(e.elements[0]);
			}
		}));
		store.add(table.onDidOpen(e => e.element && this.hostActions.open(e.element)));
		store.add(table.onContextMenu(e => {
			if (e.element) {
				const selected = table.getSelectedElements();
				this.hostActions.menu(selected.some(issue => issue.key === e.element!.key) ? selected : [e.element], isHTMLElement(e.anchor) ? e.anchor : this.host);
			}
		}));
		this.decorateHeaders();
		this.splice();
		if (this.height) {
			table.layout(this.height, this.width);
		}
	}

	/**
	 * A plain click on an editable cell. The cell hears it before the row does: the row's selection
	 * then skips the side panel (which would move the cell), and the picker drops down once the row settled.
	 */
	private armEdit(): void {
		this.editing = true;
		// A press that never becomes a click (a drag off the cell) lets go on its own.
		this.disarm.schedule();
	}

	private readonly disarm = this._register(new RunOnceScheduler(() => this.editing = false, 800));

	private editCell(issue: IFleetIssue, field: 'priority' | 'assignee', anchor: HTMLElement): void {
		this.editing = true;
		getWindow(anchor).requestAnimationFrame(() => {
			this.editing = false;
			if (anchor.isConnected) {
				this.hostActions.edit(issue, field, anchor);
			}
		});
	}

	/** Each header gets its icon, its sort arrow and a menu. */
	private decorateHeaders(): void {
		const table = this.table.value;
		if (!table) {
			return;
		}
		const shown = this.visibleColumns;
		for (const th of table.getHTMLElement().querySelectorAll<HTMLElement>('.monaco-table-th')) {
			const spec = shown[Number(th.dataset.colIndex)];
			if (!spec) {
				continue;
			}
			clearNode(th);
			const button = append(th, $('button.volt-fit-th')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('aria-haspopup', 'menu');
			button.appendChild(renderIcon(spec.icon)).classList.add('lead');
			append(button, $('span.label')).textContent = spec.label;
			const sort = this.prefs.sort?.column === spec.id ? this.prefs.sort.direction : undefined;
			if (sort) {
				button.appendChild(renderIcon(sort === 'asc' ? Codicon.arrowUp : Codicon.arrowDown)).classList.add('sort');
			}
			button.appendChild(renderIcon(Codicon.chevronDown)).classList.add('chevron');
			th.classList.toggle('sorted', !!sort);
			setAgentTooltip(button, localize('voltFleetIssueTable.headerTip', "Sort or hide {0}", spec.label));
			// The sash beside the header resizes; the button under it opens the menu.
			this.tableStore.add(addDisposableListener(button, EventType.MOUSE_DOWN, e => e.stopPropagation()));
			this.tableStore.add(addDisposableListener(button, EventType.CLICK, e => {
				EventHelper.stop(e, true);
				this.showHeaderMenu(spec, button);
			}));
		}
	}

	private showHeaderMenu(spec: IColumnSpec, anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const current = this.prefs.sort?.column === spec.id ? this.prefs.sort.direction : undefined;
		anchor.classList.add('open');
		const items: IVoltMenuItem<Pick>[] = [
			{ id: 'asc', label: localize('voltFleetIssueTable.asc', "Ascending"), icon: Codicon.arrowUp, checked: current === 'asc', data: { run: () => this.setSort({ column: spec.id, direction: 'asc' }) } },
			{ id: 'desc', label: localize('voltFleetIssueTable.desc', "Descending"), icon: Codicon.arrowDown, checked: current === 'desc', data: { run: () => this.setSort({ column: spec.id, direction: 'desc' }) } },
			{ id: 'none', label: localize('voltFleetIssueTable.noSort', "No Sorting"), icon: Codicon.dash, checked: !current, data: { run: () => this.setSort(undefined) } },
		];
		this.headerMenu.value = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			width: 220,
			ariaLabel: spec.label,
			sections: [
				{ id: 'sort', items },
				...(spec.fixed ? [] : [{
					id: 'hide', items: [{ id: 'hide', label: localize('voltFleetIssueTable.hide', "Hide Column"), icon: Codicon.eyeClosed, data: { run: () => this.setHidden(spec.id, true) } }],
				}]),
			],
			onPick: picked => picked.data?.run(),
			onHide: () => anchor.classList.remove('open'),
		});
	}

	/** The bar's Columns menu: every column with a tick, kept open while they are ticked. */
	showColumnsMenu(anchor: HTMLElement): void {
		type Pick = { readonly run: () => void };
		const hidden = () => new Set(this.prefs.hidden ?? []);
		anchor.classList.add('open');
		const handle = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			align: 'right',
			width: 220,
			ariaLabel: localize('voltFleetIssueTable.columns', "Columns"),
			sections: () => [{
				id: 'columns',
				title: localize('voltFleetIssueTable.columns', "Columns"),
				items: this.specs.map(spec => ({
					id: spec.id,
					label: spec.label,
					icon: spec.icon,
					checked: spec.fixed || !hidden().has(spec.id),
					disabled: spec.fixed,
					keepOpen: true,
					data: { run: () => this.setHidden(spec.id, !hidden().has(spec.id)) },
				})),
			}],
			footer: [{ id: 'reset', label: localize('voltFleetIssueTable.reset', "Show All Columns"), icon: Codicon.discard, data: { run: () => this.savePrefs({ hidden: [] }, true) } }],
			onPick: picked => {
				picked.data?.run();
				handle.refresh();
			},
			onHide: () => anchor.classList.remove('open'),
		});
	}

	get hiddenCount(): number {
		return this.specs.length - this.visibleColumns.length;
	}

	private setHidden(id: FleetIssueColumnId, hide: boolean): void {
		const hidden = new Set(this.prefs.hidden ?? []);
		if (hide) {
			hidden.add(id);
		} else {
			hidden.delete(id);
		}
		this.savePrefs({ hidden: [...hidden] }, true);
	}

	private setSort(sort: ITablePrefs['sort']): void {
		this.savePrefs({ sort }, false);
		this.splice();
		this.decorateHeaders();
	}

	/** Shows these issues (the tab's order, after its filters) out of `total`. */
	setIssues(issues: readonly IFleetIssue[], total: number): void {
		this.source = issues;
		this.total = total;
		this.splice();
	}

	private splice(): void {
		const table = this.table.value;
		const sort = this.prefs.sort;
		const spec = sort && this.specs.find(item => item.id === sort.column);
		this.rows = spec ? [...this.source].sort((a, b) => sort!.direction === 'asc' ? spec.compare(a, b) : spec.compare(b, a)) : this.source;
		this.count.textContent = this.rows.length === this.total ? String(this.rows.length) : localize('voltFleetIssueTable.countOf', "{0} of {1}", this.rows.length, this.total);
		this.sortNote.textContent = spec ? localize('voltFleetIssueTable.sortedBy', "Sorted by {0}, {1}", spec.label, sort!.direction === 'asc' ? localize('voltFleetIssueTable.ascShort', "ascending") : localize('voltFleetIssueTable.descShort', "descending")) : '';
		if (!table) {
			return;
		}
		const focused = table.getFocusedElements()[0]?.key;
		const selected = new Set(table.getSelectedElements().map(issue => issue.key));
		table.splice(0, table.length, this.rows);
		const at = focused ? this.rows.findIndex(issue => issue.key === focused) : -1;
		if (at >= 0) {
			table.setFocus([at]);
		}
		const picked = this.rows.flatMap((issue, index) => selected.has(issue.key) ? [index] : []);
		if (picked.length) {
			table.setSelection(picked);
		}
	}

	/** Puts focus and selection on this issue, as the list does when the page closes. */
	reveal(key: string): void {
		const table = this.table.value;
		const at = this.rows.findIndex(issue => issue.key === key);
		if (table && at >= 0) {
			table.setFocus([at]);
			table.setSelection([at]);
			table.reveal(at);
		}
	}

	selectedIssues(): IFleetIssue[] {
		return this.table.value?.getSelectedElements() ?? [];
	}

	focusedIssue(): IFleetIssue | undefined {
		return this.table.value?.getFocusedElements()[0];
	}

	focus(): void {
		const table = this.table.value;
		if (!table) {
			return;
		}
		table.domFocus();
		if (!table.getFocus().length && table.length) {
			table.setFocus([0]);
		}
	}

	move(step: number): void {
		const table = this.table.value;
		if (!table) {
			return;
		}
		table.domFocus();
		if (step > 0) {
			table.focusNext();
		} else {
			table.focusPrevious();
		}
		const at = table.getFocus()[0];
		if (at !== undefined) {
			table.reveal(at);
			table.setSelection([at]);
		}
	}

	/** Draws the rows again (the clock moved, a chat changed) without moving anything. */
	rerender(): void {
		const table = this.table.value;
		if (table) {
			table.rerender();
		}
	}

	layout(height: number, width: number): void {
		this.height = Math.max(0, height - this.footer.offsetHeight);
		this.width = width;
		this.table.value?.layout(this.height, width);
	}

	private readPrefs(): ITablePrefs {
		try {
			const raw = JSON.parse(this.storage.get(PREFS_KEY, StorageScope.PROFILE, '{}'));
			return raw && typeof raw === 'object' ? raw as ITablePrefs : {};
		} catch {
			return {};
		}
	}

	private savePrefs(change: Partial<ITablePrefs>, rebuild: boolean): void {
		this.prefs = { ...this.prefs, ...change };
		this.storage.store(PREFS_KEY, JSON.stringify(this.prefs), StorageScope.PROFILE, StorageTarget.USER);
		if (rebuild) {
			this.build();
		}
	}
}
