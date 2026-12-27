/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltTicketSummary } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { START_TICKET_CHAT_COMMAND_ID, ticketStateIcon } from './agentTicketActions.js';
import { IAgentTicketService, IProjectTickets } from './agentTicketService.js';

/** The Fleet page's row height (agentFleetPage.ts). */
const ROW_HEIGHT = 50;

interface IFleetChat {
	readonly id: string;
	readonly title: string;
	readonly running: boolean;
}

interface IFleetTicketRow {
	readonly ticket: IVoltTicketSummary;
	readonly projectName: string;
	readonly root: URI;
	/** Where it is listed from: the project, or the tracker (Linear) and the project a chat starts in. */
	readonly where: string;
	/** The chats attached to it, the working ones first. */
	readonly chats: readonly IFleetChat[];
}

interface ITicketActions {
	start(row: IFleetTicketRow): void;
	openTracker(row: IFleetTicketRow): void;
}

interface ITicketTemplate {
	readonly tile: HTMLElement;
	readonly title: HTMLElement;
	readonly state: HTMLElement;
	readonly description: HTMLElement;
	readonly clock: HTMLElement;
	readonly actions: HTMLElement;
	readonly store: DisposableStore;
}

class TicketDelegate implements IListVirtualDelegate<IFleetTicketRow> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return TicketRenderer.TEMPLATE_ID;
	}
}

function rowAction(parent: HTMLElement, store: DisposableStore, icon: ThemeIcon, label: string, run: () => void): void {
	const el = append(parent, $('span.volt-fleet-row-action'));
	el.setAttribute('role', 'button');
	el.setAttribute('aria-label', label);
	el.appendChild(renderIcon(icon));
	setAgentTooltip(el, label);
	for (const type of ['pointerdown', 'mousedown', 'mouseup', 'dblclick']) {
		store.add(addDisposableListener(el, type, e => e.stopPropagation()));
	}
	store.add(addDisposableListener(el, EventType.CLICK, e => {
		EventHelper.stop(e, true);
		run();
	}));
}

function chatsLine(row: IFleetTicketRow): string {
	if (!row.chats.length) {
		return localize('voltTicket.fleet.noChat', "No chat yet");
	}
	const working = row.chats.filter(chat => chat.running).length;
	const names = row.chats.slice(0, 2).map(chat => chat.title).join(', ');
	const more = row.chats.length > 2 ? localize('voltTicket.fleet.more', " and {0} more", row.chats.length - 2) : '';
	return working
		? localize('voltTicket.fleet.working', "{0} working: {1}{2}", working, names, more)
		: `${names}${more}`;
}

/** An open ticket: its state, "#21 title", its project and the chats attached to it. */
class TicketRenderer implements IListRenderer<IFleetTicketRow, ITicketTemplate> {
	static readonly TEMPLATE_ID = 'voltFleetTicketRow';
	readonly templateId = TicketRenderer.TEMPLATE_ID;

	constructor(private readonly actions: ITicketActions) { }

	renderTemplate(container: HTMLElement): ITicketTemplate {
		const row = append(container, $('.volt-customize-row.volt-fleet-row.volt-fleet-ticket'));
		const tile = append(row, $('.volt-customize-tile'));
		const copy = append(row, $('.volt-customize-row-copy'));
		const line = append(copy, $('.volt-customize-row-line'));
		const title = append(line, $('span.name'));
		const state = append(line, $('span.volt-customize-badge.volt-fleet-state'));
		const description = append(copy, $('span.description'));
		const trailing = append(row, $('.volt-fleet-trailing.has-actions'));
		const clock = append(trailing, $('span.volt-fleet-clock'));
		const actions = append(trailing, $('.volt-fleet-row-actions'));
		return { tile, title, state, description, clock, actions, store: new DisposableStore() };
	}

	renderElement(row: IFleetTicketRow, _index: number, t: ITicketTemplate): void {
		t.store.clear();
		const { ticket } = row;
		clearNode(t.tile);
		t.tile.appendChild(renderIcon(ticketStateIcon(ticket.state)));
		t.title.textContent = `${ticket.label} ${ticket.title}`;
		t.state.textContent = row.chats.length
			? (row.chats.length === 1 ? localize('voltTicket.fleet.oneChat', "1 chat") : localize('voltTicket.fleet.chats', "{0} chats", row.chats.length))
			: ticket.stateName;
		t.description.textContent = [row.where, chatsLine(row), ticket.labels.slice(0, 3).join(', ')].filter(Boolean).join(' \u00b7 ');
		t.clock.textContent = ticket.updatedAt ? fromNow(ticket.updatedAt, true) : '';
		clearNode(t.actions);
		rowAction(t.actions, t.store, Codicon.add, row.chats.length ? localize('voltTicket.fleet.another', "Start Another Chat on It") : localize('voltTicket.fleet.start', "Start a Chat on It"), () => this.actions.start(row));
		rowAction(t.actions, t.store, Codicon.linkExternal, localize('voltTicket.menuOpen', "Open in Tracker"), () => this.actions.openTracker(row));
	}

	disposeElement(_row: IFleetTicketRow, _index: number, t: ITicketTemplate): void {
		t.store.clear();
	}

	disposeTemplate(t: ITicketTemplate): void {
		t.store.dispose();
	}
}

/**
 * The Fleet page's Tickets group: the open tickets of every project (its repository's issues),
 * each with the chats attached to it. Opening a row goes to its chat, or starts one when it has
 * none; the row's + starts another. Hidden while no project has a ticket.
 */
export class AgentFleetTickets extends Disposable {

	private readonly host: HTMLElement;
	private readonly list: WorkbenchList<IFleetTicketRow>;
	private query = '';
	private height = 0;
	private shown: string | undefined;
	private total = 0;

	/** Open tickets across the projects, whatever the filter. */
	get ticketCount(): number {
		return this.total;
	}

	constructor(
		private readonly section: HTMLElement,
		private readonly count: HTMLElement,
		/** The page lays its scrollbar out again when the group's height changes. */
		private readonly onDidResize: () => void,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@ICommandService private readonly commands: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.host = append(append(section, $('.volt-customize-card')), $('.volt-fleet-list'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<IFleetTicketRow>, 'voltFleetTickets', this.host, new TicketDelegate(), [new TicketRenderer({
			start: row => this.start(row),
			openTracker: row => void this.openerService.open(URI.parse(row.ticket.url), { openExternal: true }),
		})], {
			identityProvider: { getId: (row: IFleetTicketRow) => row.ticket.key },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTicket.fleet.aria', "Open tickets"),
				getAriaLabel: (row: IFleetTicketRow) => [`${row.ticket.label} ${row.ticket.title}`, row.ticket.stateName, row.projectName, chatsLine(row)].join(', '),
			},
		}));
		this._register(this.list.onDidOpen(e => {
			const row = e.element;
			if (!row) {
				return;
			}
			// The ticket page: the ticket in full, every ticket beside it, and its chats.
			void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: row.ticket.ref, root: row.root, projectName: row.projectName });
		}));
		this._register(this.tickets.onDidChange(() => this.paint()));
		this._register(this.history.onDidChange(() => this.paint()));
		this.section.style.display = 'none';
		this.paint();
	}

	/** Opens the ticket page on the first ticket (what is being worked on leads); false when there is none. */
	openFirst(): boolean {
		const row = this.rows(this.tickets.knownProjectTickets)[0];
		if (!row) {
			return false;
		}
		void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: row.ticket.ref, root: row.root, projectName: row.projectName });
		return true;
	}

	/** Reads the trackers again (at most once a minute unless `force`) and repaints. */
	refresh(force = false): void {
		void this.tickets.projectTickets(force).then(() => this.paint(), () => undefined);
	}

	setQuery(query: string): void {
		if (query !== this.query) {
			this.query = query;
			this.paint();
		}
	}

	layout(): void {
		this.list.layout(this.height, this.host.clientWidth || undefined);
	}

	private start(row: IFleetTicketRow): void {
		void this.commands.executeCommand(START_TICKET_CHAT_COMMAND_ID, { root: row.root, projectName: row.projectName, ref: row.ticket.ref });
	}

	private rows(projects: readonly IProjectTickets[]): IFleetTicketRow[] {
		const rows: IFleetTicketRow[] = [];
		for (const project of projects) {
			for (const ticket of project.tickets) {
				const chats = this.tickets.sessionsFor(ticket.key).flatMap((id): IFleetChat[] => {
					const meta = this.history.get(id);
					return meta && !meta.archived ? [{ id, title: meta.title || localize('voltTicket.untitled', "Untitled chat"), running: meta.status === 'running' }] : [];
				}).sort((a, b) => Number(b.running) - Number(a.running));
				rows.push({ ticket, projectName: project.projectName, root: project.root, where: project.source ? `${project.source} \u00b7 ${project.projectName}` : project.projectName, chats });
			}
		}
		// What is being worked on leads, then the rest by when they last changed.
		return rows.sort((a, b) => Number(b.chats.some(chat => chat.running)) - Number(a.chats.some(chat => chat.running))
			|| Number(b.chats.length > 0) - Number(a.chats.length > 0)
			|| (b.ticket.updatedAt ?? 0) - (a.ticket.updatedAt ?? 0));
	}

	private paint(): void {
		const all = this.rows(this.tickets.knownProjectTickets);
		this.total = all.length;
		const q = this.query.trim().toLowerCase();
		const rows = q ? all.filter(row => [row.ticket.label, row.ticket.title, row.ticket.stateName, row.projectName, ...row.ticket.labels, ...row.chats.map(chat => chat.title)].join(' ').toLowerCase().includes(q)) : all;
		this.section.style.display = rows.length ? '' : 'none';
		const attached = all.filter(row => row.chats.length).length;
		this.count.textContent = all.length ? (attached ? localize('voltTicket.fleet.count', "{0}, {1} with a chat", all.length, attached) : String(all.length)) : '';
		const shown = JSON.stringify(rows.map(row => [row.ticket, row.projectName, row.chats, row.ticket.updatedAt ? fromNow(row.ticket.updatedAt, true) : '']));
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		const focused = this.list.getFocus()[0];
		this.height = rows.length * ROW_HEIGHT;
		this.host.style.height = `${this.height}px`;
		this.list.layout(this.height, this.host.clientWidth || undefined);
		this.list.splice(0, this.list.length, rows);
		if (focused !== undefined && focused < rows.length) {
			this.list.setFocus([focused]);
		}
		this.onDidResize();
	}
}
