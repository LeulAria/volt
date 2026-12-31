/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoltTicketRef, ticketKey, VoltTicketState, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_SHAPES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { appendFleetSection } from '../fleet/fleetKit.js';
import { IAgentPullRequestService } from '../pullRequests/agentPullRequestService.js';
import { AgentFleetIssueActions, fleetIssueFor, IFleetIssue } from './agentFleetIssueModel.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { IAgentTicketService } from './agentTicketService.js';
import { IAgentTrackerService, ITrackerIssueList } from './agentTrackers.js';

/**
 * An issue's sub-issues (a Jira sub-task, a Linear or GitHub sub-issue) or, for an epic, the issues
 * in it; and the issue it is part of. Each child can get its own agent, all open ones at once, and a
 * new sub-issue can be added where the tracker has parents. Used by the panel beside the list and
 * by the issue page, so both offer the same.
 */

const ROW_HEIGHT = 30;

interface IChildRow {
	readonly key: string;
	readonly ref: IVoltTicketRef;
	readonly label: string;
	readonly title: string;
	readonly state: VoltTicketState;
	/** Its chats, when Volt has any on it. */
	readonly working: boolean;
}

class ChildDelegate implements IListVirtualDelegate<IChildRow> {
	getHeight(): number { return ROW_HEIGHT; }
	getTemplateId(): string { return ChildRenderer.ID; }
}

interface IChildTemplate {
	readonly icon: HTMLElement;
	readonly key: HTMLElement;
	readonly title: HTMLElement;
	readonly start: HTMLButtonElement;
	readonly store: DisposableStore;
	current: IChildRow | undefined;
}

class ChildRenderer implements IListRenderer<IChildRow, IChildTemplate> {
	static readonly ID = 'voltFleetIssueChild';
	readonly templateId = ChildRenderer.ID;

	constructor(private readonly onStart: (row: IChildRow) => void) { }

	renderTemplate(container: HTMLElement): IChildTemplate {
		const row = append(container, $('.volt-fleet-issue-child'));
		const template: IChildTemplate = {
			icon: append(row, $('span.icon')),
			key: append(row, $('span.key')),
			title: append(row, $('span.title')),
			start: append(row, $('button.start')) as HTMLButtonElement,
			store: new DisposableStore(),
			current: undefined,
		};
		template.start.type = 'button';
		template.start.appendChild(renderIcon(Codicon.send));
		const tip = localize('voltFleetChildren.startTip', "Start an agent on this one");
		template.start.setAttribute('aria-label', tip);
		setAgentTooltip(template.start, tip);
		template.store.add(addDisposableListener(template.start, EventType.CLICK, e => {
			EventHelper.stop(e, true);
			if (template.current) {
				this.onStart(template.current);
			}
		}));
		return template;
	}

	renderElement(row: IChildRow, _index: number, t: IChildTemplate): void {
		t.current = row;
		const done = row.state === 'done' || row.state === 'canceled';
		t.icon.className = `icon state-${row.state}`;
		t.icon.replaceChildren(renderIcon(done ? Codicon.passFilled : row.working ? ThemeLoading : row.state === 'started' ? Codicon.circleLargeFilled : Codicon.circleLarge));
		t.key.textContent = row.label;
		t.title.textContent = row.title;
		t.title.title = row.title;
		t.title.classList.toggle('done', done);
		t.start.hidden = done;
	}

	disposeTemplate(t: IChildTemplate): void {
		t.store.dispose();
	}
}

const ThemeLoading = ThemeIcon.modify(Codicon.loading, 'spin');

export class FleetIssueChildren extends Disposable {

	readonly element = $('.volt-fleet-issue-children');
	private readonly head: HTMLElement;
	private readonly parentRow: HTMLElement;
	private readonly host: HTMLElement;
	private readonly list: WorkbenchList<IChildRow>;
	private readonly headStore = this._register(new DisposableStore());
	private readonly epicList = this._register(new MutableDisposable<ITrackerIssueList>());
	private readonly epicListener = this._register(new MutableDisposable());
	private issue: IFleetIssue | undefined;
	private shown: string | undefined;
	private asked = new Set<string>();

	constructor(
		private readonly actions: AgentFleetIssueActions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IAgentPullRequestService private readonly pullRequests: IAgentPullRequestService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.parentRow = append(this.element, $('.volt-fleet-issue-parent'));
		this.head = append(this.element, $('.children-head'));
		this.host = append(this.element, $('.volt-fleet-issue-links.children'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IChildRow>, 'VoltFleetIssueChildren', this.host, new ChildDelegate(), [new ChildRenderer(row => void this.start([row]))], {
			identityProvider: { getId: (row: IChildRow) => row.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltFleetChildren.aria', "Sub-issues"),
				getAriaLabel: (row: IChildRow) => `${row.label} ${row.title}, ${row.state}`,
			},
		}));
		this._register(this.list.onDidOpen(e => e.element && void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: e.element.ref })));
		this._register(this.trackers.onDidChangeIssues(() => this.issue && this.show(this.issue)));
		this.element.hidden = true;
	}

	/** Whether the issue is an epic its tracker lists issues under. */
	private isEpic(issue: IFleetIssue): boolean {
		const connection = this.trackers.connectionFor(issue.ref);
		return !!connection && !!issue.tracker?.container && VOLT_TRACKER_CAPABILITIES[connection.provider].supportsEpics && /epic/i.test(issue.tracker.type ?? '');
	}

	show(issue: IFleetIssue): void {
		const changed = issue.key !== this.issue?.key;
		this.issue = issue;
		const connection = this.trackers.connectionFor(issue.ref);
		if (!connection || !issue.tracker) {
			this.element.hidden = true;
			return;
		}
		const epic = this.isEpic(issue);
		if (changed) {
			this.epicList.clear();
			if (epic && issue.tracker.container) {
				// An epic's issues are asked for as a list (Jira's children of an epic are not sub-tasks).
				const list = this.trackers.query({ connectionId: connection.id, containerId: issue.tracker.container.id, grouping: { kind: 'epic', id: issue.label }, states: ['open', 'started', 'done'], limit: 50 });
				this.epicList.value = list;
				this.epicListener.value = list.onDidChange(() => this.issue?.key === issue.key && this.show(issue));
			}
		}
		const detail = this.trackers.issue(issue.ref).value;
		if (!detail && !this.asked.has(issue.key)) {
			this.asked.add(issue.key);
			this.trackers.readIssue(issue.ref).then(() => this.issue?.key === issue.key && this.show(issue), () => undefined);
		}
		const rows: IChildRow[] = epic
			? (this.epicList.value?.issues ?? []).map(child => this.row(child.ref, child.label, child.title, child.state))
			: (detail?.children ?? []).flatMap(child => child.ref ? [this.row(child.ref, child.label, child.title, child.state ?? 'open')] : []);
		const parent = detail?.parent ?? issue.tracker.parent;
		const can = VOLT_TRACKER_CAPABILITIES[connection.provider];
		const canAdd = can.supportsCreate && (epic || can.supportsParents);
		const signature = JSON.stringify([issue.key, rows, parent?.label, canAdd, epic]);
		if (signature === this.shown) {
			return;
		}
		this.shown = signature;
		this.element.hidden = !rows.length && !parent && !canAdd;
		this.headStore.clear();
		this.paintParent(parent);
		this.paintHead(issue, rows, epic, canAdd);
		this.host.hidden = !rows.length;
		const height = rows.length * ROW_HEIGHT;
		this.host.style.height = `${height}px`;
		this.list.layout(height, this.host.clientWidth || undefined);
		this.list.splice(0, this.list.length, rows);
	}

	private row(ref: IVoltTicketRef, label: string, title: string, state: VoltTicketState): IChildRow {
		const key = ticketKey(ref);
		return { key, ref, label, title, state, working: this.tickets.sessionsFor(key).some(id => this.history.get(id)?.status === 'running') };
	}

	private paintParent(parent: { readonly label: string; readonly title: string; readonly ref?: IVoltTicketRef } | undefined): void {
		clearNode(this.parentRow);
		this.parentRow.hidden = !parent;
		if (!parent) {
			return;
		}
		append(this.parentRow, $('span.word')).textContent = localize('voltFleetChildren.partOf', "Part of");
		const link = append(this.parentRow, $('button.link')) as HTMLButtonElement;
		link.type = 'button';
		append(link, $('span.key')).textContent = parent.label;
		append(link, $('span.title')).textContent = parent.title;
		link.disabled = !parent.ref;
		this.headStore.add(addDisposableListener(link, EventType.CLICK, () => parent.ref && void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: parent.ref })));
	}

	private paintHead(issue: IFleetIssue, rows: readonly IChildRow[], epic: boolean, canAdd: boolean): void {
		clearNode(this.head);
		const done = rows.filter(row => row.state === 'done' || row.state === 'canceled').length;
		const section = appendFleetSection(this.head, epic ? localize('voltFleetChildren.inEpic', "Issues in this epic") : localize('voltFleetChildren.title', "Sub-issues"), rows.length ? localize('voltFleetChildren.done', "{0} of {1} done", done, rows.length) : undefined);
		const tools = append(section, $('span.tools'));
		const open = rows.filter(row => row.state !== 'done' && row.state !== 'canceled');
		if (open.length > 1) {
			const all = append(tools, $('button.tool')) as HTMLButtonElement;
			all.type = 'button';
			all.appendChild(renderIcon(Codicon.send));
			append(all, $('span')).textContent = localize('voltFleetChildren.startAll', "Start {0}", open.length);
			setAgentTooltip(all, localize('voltFleetChildren.startAllTip', "Start an agent on each open one, each in its own chat"));
			this.headStore.add(addDisposableListener(all, EventType.CLICK, () => void this.start(open)));
		}
		if (canAdd) {
			const add = append(tools, $('button.tool.icon-only')) as HTMLButtonElement;
			add.type = 'button';
			add.appendChild(renderIcon(Codicon.add));
			const tip = epic ? localize('voltFleetChildren.addToEpic', "Add an issue to this epic") : localize('voltFleetChildren.add', "Add a sub-issue");
			add.setAttribute('aria-label', tip);
			setAgentTooltip(add, tip);
			this.headStore.add(addDisposableListener(add, EventType.CLICK, () => void this.add(issue, epic)));
		}
	}

	/** A chat drafted on each, in the background but the first: nothing is sent until the user sends it. */
	private async start(rows: readonly IChildRow[]): Promise<void> {
		const parent = this.issue;
		for (const [index, row] of rows.entries()) {
			const issue = fleetIssueFor({
				summary: { key: row.key, ref: row.ref, label: row.label, title: row.title, url: '', state: row.state, stateName: row.state, assignees: [], labels: [] },
				...(parent?.root ? { root: parent.root } : {}),
				...(parent?.projectName ? { projectName: parent.projectName } : {}),
			}, this.tickets, this.history, this.pullRequests);
			await this.actions.start(issue, { background: rows.length > 1 && index > 0 });
		}
	}

	private async add(issue: IFleetIssue, epic: boolean): Promise<void> {
		const connection = this.trackers.connectionFor(issue.ref);
		const container = issue.tracker?.container;
		if (!connection || !container || !issue.tracker) {
			return;
		}
		const noun = VOLT_TRACKER_SHAPES[connection.provider].issue.singular.toLowerCase();
		const title = await this.quickInput.input({
			title: epic ? localize('voltFleetChildren.addEpicTitle', "New {0} in {1}", noun, issue.label) : localize('voltFleetChildren.addTitle', "New sub-{0} of {1}", noun, issue.label),
			placeHolder: localize('voltFleetChildren.addPlaceholder', "What needs doing?"),
			validateInput: async value => value.trim() ? undefined : localize('voltFleetChildren.addEmpty', "Give it a title"),
		});
		if (!title?.trim()) {
			return;
		}
		try {
			const created = await this.trackers.createIssue(connection.id, container.id, { title: title.trim(), parent: { id: issue.tracker.id, label: issue.label, epic } }, 'user');
			this.notifications.info(localize('voltFleetChildren.added', "Added {0} under {1}.", created.label, issue.label));
			this.shown = undefined;
			if (epic) {
				void this.epicList.value?.refresh();
			} else {
				await this.trackers.readIssue(issue.ref, true);
			}
		} catch (err) {
			this.notifications.error(`${issue.label}: ${voltTicketErrorMessage(err)}`);
		}
	}

	/** After the element was put in a view, or the view's width changed. */
	layout(): void {
		if (this.host.isConnected && !this.host.hidden) {
			this.list.layout(this.list.length * ROW_HEIGHT, this.host.clientWidth || undefined);
		}
	}
}
