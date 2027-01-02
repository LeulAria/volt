/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentTickets.css';
import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { ILinkedChat } from '../../common/agentTickets.js';
import { dockListRowHeight } from '../chrome/agentDockRowHeight.js';
import { OPEN_AGENT_COMMAND_ID } from '../editor/agentEditorInput.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';
import { LINK_TICKET_COMMAND_ID, OPEN_TICKET_COMMAND_ID, SPIN_OFF_CHAT_COMMAND_ID, ticketStateIcon, UNLINK_TICKET_COMMAND_ID } from './agentTicketActions.js';
import { IAgentTicketService, ticketRowLabel, ticketStateLabel } from './agentTicketService.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { URI } from '../../../../../base/common/uri.js';

/** Linked chats shown before "Show more". */
const COLLAPSED_CHATS = 4;

interface ISpinOffRow {
	readonly spinOff: true;
}
interface IShowMoreRow {
	readonly showMore: number;
}
/** A chat in the list: tied to this one, or this one itself (`self`), first under its ticket. */
type DockChat = ILinkedChat | { readonly id: string; readonly relation: 'self' };
type TicketDockRow = DockChat | ISpinOffRow | IShowMoreRow;
const SPIN_OFF_ROW: ISpinOffRow = { spinOff: true };
const isSpinOff = (row: TicketDockRow): row is ISpinOffRow => 'spinOff' in row;
const isShowMore = (row: TicketDockRow): row is IShowMoreRow => 'showMore' in row;

class RowDelegate implements IListVirtualDelegate<TicketDockRow> {
	getHeight(): number {
		return dockListRowHeight();
	}
	getTemplateId(row: TicketDockRow): string {
		return isSpinOff(row) || isShowMore(row) ? ActionRowRenderer.TEMPLATE_ID : ChatRowRenderer.TEMPLATE_ID;
	}
}

interface IChatTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly relation: HTMLElement;
}

function relationLabel(relation: DockChat['relation']): string {
	return relation === 'self' ? localize('voltTicket.relSelf', "This chat")
		: relation === 'parent' ? localize('voltTicket.relParent', "Started this chat")
			: relation === 'child' ? localize('voltTicket.relChild', "Spun off")
				: localize('voltTicket.relTicket', "Same ticket");
}

/** A chat tied to this one: whether it is working, its title, and how it is tied. */
class ChatRowRenderer implements IListRenderer<DockChat, IChatTemplate> {
	static readonly TEMPLATE_ID = 'voltTicketDockChat';
	readonly templateId = ChatRowRenderer.TEMPLATE_ID;

	constructor(private readonly history: IAgentHistoryService) { }

	renderTemplate(container: HTMLElement): IChatTemplate {
		const row = container;
		row.classList.add('volt-pr-dock-link', 'volt-ticket-dock-chat');
		const icon = append(row, $('span.volt-pr-dock-icon'));
		const label = append(row, $('span.volt-pr-dock-label'));
		const relation = append(row, $('span.volt-ticket-dock-relation'));
		return { row, icon, label, relation };
	}

	renderElement(chat: DockChat, _index: number, template: IChatTemplate): void {
		const meta = this.history.get(chat.id);
		const status = meta?.status ?? 'idle';
		template.row.dataset.status = status;
		template.row.classList.toggle('self', chat.relation === 'self');
		template.icon.replaceChildren(renderIcon(
			status === 'running' ? Codicon.circleFilled
				: status === 'error' ? Codicon.error
					: status === 'done' ? Codicon.check
						: chat.relation === 'parent' ? Codicon.arrowUp : Codicon.comment));
		template.label.textContent = meta?.title || localize('voltTicket.untitled', "Untitled chat");
		template.relation.textContent = status === 'running' ? localize('voltTicket.working', "Working") : relationLabel(chat.relation);
	}

	disposeTemplate(): void { }
}

interface IActionTemplate {
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
}

class ActionRowRenderer implements IListRenderer<ISpinOffRow | IShowMoreRow, IActionTemplate> {
	static readonly TEMPLATE_ID = 'voltTicketDockAction';
	readonly templateId = ActionRowRenderer.TEMPLATE_ID;

	renderTemplate(container: HTMLElement): IActionTemplate {
		container.classList.add('volt-pr-dock-link', 'volt-ticket-dock-action');
		const icon = append(container, $('span.volt-pr-dock-icon'));
		const label = append(container, $('span.volt-pr-dock-label'));
		return { icon, label };
	}

	renderElement(row: ISpinOffRow | IShowMoreRow, _index: number, template: IActionTemplate): void {
		template.icon.replaceChildren(renderIcon(isSpinOff(row) ? Codicon.add : Codicon.chevronDown));
		template.label.textContent = isSpinOff(row)
			? localize('voltTicket.spinOffRow', "Spin off a chat")
			: localize('voltTicket.showMore', "Show {0} more", row.showMore);
	}

	disposeTemplate(): void { }
}

type MenuPick = 'open' | 'refresh' | 'change' | 'copyBranch' | 'unlink';

/**
 * The side toolbar's Ticket group: the ticket the chat works on (its state and "#212: title";
 * opens it in the tracker), then the chats that belong with this one, each opening on a click, and
 * a row that spins off a new one. Without a ticket the first row links one.
 */
export class AgentTicketDockControl extends Disposable {

	private readonly element: HTMLElement;
	private readonly main: HTMLButtonElement;
	private readonly icon: HTMLElement;
	private readonly label: HTMLElement;
	private readonly state: HTMLElement;
	private readonly more: HTMLButtonElement;
	private readonly listHost: HTMLElement;
	private readonly list: WorkbenchList<TicketDockRow>;
	private sessionId: string | undefined;
	private expanded = false;
	private _chatCount = 0;
	/** The height the list's rows were last drawn at (a mouse's, or a finger's in the phone's sheet). */
	private rowHeight = dockListRowHeight();

	private readonly _onDidRender = this._register(new Emitter<void>());
	/** The chat's linked chats changed: the group heading's count follows. */
	readonly onDidRender: Event<void> = this._onDidRender.event;

	constructor(
		parent: HTMLElement,
		@IAgentTicketService private readonly tickets: IAgentTicketService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@IClipboardService private readonly clipboardService: IClipboardService,
	) {
		super();
		this.element = append(parent, $('.volt-agent-dock-row.volt-pr-dock.volt-ticket-dock'));
		this.main = append(this.element, $('button.volt-pr-dock-main')) as HTMLButtonElement;
		this.main.type = 'button';
		this.icon = append(this.main, $('span.volt-pr-dock-icon'));
		this.label = append(this.main, $('span.volt-pr-dock-label'));
		this.state = append(this.main, $('span.volt-ticket-dock-state'));
		this.more = append(this.element, $('button.volt-pr-dock-checks.volt-ticket-dock-more')) as HTMLButtonElement;
		this.more.type = 'button';
		this.more.setAttribute('aria-label', localize('voltTicket.moreAria', "Ticket actions"));
		append(this.more, renderIcon(Codicon.ellipsis));
		this.listHost = append(parent, $('.volt-pr-dock-links.volt-ticket-dock-links'));
		this.list = this._register(instantiationService.createInstance(WorkbenchList<TicketDockRow>, 'VoltAgentDockTicketChats', this.listHost, new RowDelegate(), [new ChatRowRenderer(this.history), new ActionRowRenderer()], {
			identityProvider: { getId: (row: TicketDockRow) => isSpinOff(row) ? 'spinOff' : isShowMore(row) ? 'showMore' : row.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltTicket.chatsAria', "Chats linked to this chat"),
				getAriaLabel: (row: TicketDockRow) => isSpinOff(row) ? localize('voltTicket.spinOffRow', "Spin off a chat")
					: isShowMore(row) ? localize('voltTicket.showMore', "Show {0} more", row.showMore)
						: `${this.history.get(row.id)?.title ?? ''}, ${relationLabel(row.relation)}`,
			},
		}));
		this._register(this.list.onDidOpen(e => {
			const row = e.element;
			if (!row) {
				return;
			}
			if (isSpinOff(row)) {
				void this.commandService.executeCommand(SPIN_OFF_CHAT_COMMAND_ID, this.sessionId);
			} else if (isShowMore(row)) {
				this.expanded = true;
				this.renderChats();
			} else if (row.id !== this.sessionId) {
				void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, row.id);
			}
			this.list.setSelection([]);
			this.list.setFocus([]);
		}));
		// The ticket opens in Fleet (the tracker is a menu item away); without one, the row links one.
		this._register(addDisposableListener(this.main, 'click', () => this.openTicket()));
		this._register(addDisposableListener(this.more, 'click', e => {
			e.stopPropagation();
			this.showMenu();
		}));
		this._register(this.tickets.onDidChange(sessionIds => {
			if (this.sessionId && sessionIds.includes(this.sessionId)) {
				this.render();
			}
		}));
		// A linked chat started or finished working or was renamed; this chat got its first turn (it can spin off now).
		// The ticket row too: links read after the row was first drawn show without waiting for a change of their own.
		this._register(this.history.onDidChange(() => this.render()));
		this.render();
	}

	/** Whether the chat on screen works on a ticket (the collapsed toolbar shows its button then). */
	get linked(): boolean {
		return !!this.sessionId && !!this.tickets.ticketOf(this.sessionId);
	}

	/** The chat's ticket, in Fleet's Tracker tab; without one, linking one. */
	openTicket(): void {
		const linked = this.sessionId ? this.tickets.ticketOf(this.sessionId) : undefined;
		if (!linked || !this.sessionId) {
			void this.commandService.executeCommand(LINK_TICKET_COMMAND_ID, this.sessionId);
			return;
		}
		const meta = this.history.get(this.sessionId);
		void this.commandService.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, {
			ref: linked.ref,
			...(meta?.workspaceFolder ? { root: URI.file(meta.workspaceFolder), projectName: meta.workspaceLabel } : {}),
		});
	}

	setSession(sessionId: string | undefined): void {
		if (sessionId === this.sessionId) {
			return;
		}
		this.sessionId = sessionId;
		this.expanded = false;
		this.render();
	}

	/** The chats tied to this one. */
	get chatCount(): number {
		return this._chatCount;
	}

	/** The toolbar opened: in the phone's sheet the list's rows are a finger tall, beside the chat a mouse's. */
	layout(): void {
		if (this.rowHeight !== dockListRowHeight()) {
			this.renderChats();
		}
	}

	private render(): void {
		this.renderRow();
		this.renderChats();
		this._onDidRender.fire();
	}

	private renderRow(): void {
		const link = this.sessionId ? this.tickets.ticketOf(this.sessionId) : undefined;
		this.element.classList.toggle('linked', !!link);
		this.more.classList.toggle('hidden', !link);
		this.icon.className = 'volt-pr-dock-icon';
		if (!link) {
			this.icon.replaceChildren(renderIcon(Codicon.issues));
			this.label.textContent = localize('voltTicket.linkRow', "Link a ticket");
			this.state.textContent = '';
			this.main.removeAttribute('aria-label');
			return;
		}
		const state = link.snapshot?.state;
		this.icon.classList.add(`volt-ticket-state-${state ?? 'open'}`);
		this.icon.replaceChildren(renderIcon(link.problem && !link.snapshot ? Codicon.warning : ticketStateIcon(state)));
		this.label.textContent = ticketRowLabel(link);
		this.state.textContent = link.problem && !link.snapshot ? localize('voltTicket.unread', "Not read") : ticketStateLabel(link);
		this.main.setAttribute('aria-label', localize('voltTicket.openPageAria', "{0}, {1}: open the ticket", ticketRowLabel(link), ticketStateLabel(link)));
	}

	private renderChats(): void {
		const chats: DockChat[] = this.sessionId ? this.tickets.linkedChats(this.sessionId) : [];
		this._chatCount = chats.length;
		const shown = this.expanded || chats.length <= COLLAPSED_CHATS ? chats : chats.slice(0, COLLAPSED_CHATS - 1);
		const rows: TicketDockRow[] = [
			...shown,
			...(shown.length < chats.length ? [{ showMore: chats.length - shown.length }] : []),
			// A chat with turns can hand work off; an empty one has nothing to hand over.
			...(this.sessionId && (this.history.get(this.sessionId)?.turnCount ?? 0) > 0 ? [SPIN_OFF_ROW] : []),
		];
		this.rowHeight = dockListRowHeight();
		const height = rows.length * this.rowHeight;
		this.listHost.style.height = `${height}px`;
		this.listHost.style.display = height ? '' : 'none';
		this.list.layout(height);
		this.list.splice(0, this.list.length, rows);
	}

	private showMenu(): void {
		const sessionId = this.sessionId;
		const link = sessionId ? this.tickets.ticketOf(sessionId) : undefined;
		if (!sessionId || !link) {
			return;
		}
		const branch = this.tickets.branchNameFor(sessionId);
		const item = (id: MenuPick, label: string, icon: ThemeIcon): IVoltMenuItem<MenuPick> => ({ id, label, icon, data: id });
		showVoltMenu<MenuPick>(this.contextViewService, {
			anchor: this.more,
			align: 'right',
			ariaLabel: localize('voltTicket.moreAria', "Ticket actions"),
			width: 240,
			sections: [
				{
					id: 'ticket',
					...(link.problem ? { title: link.problem } : {}),
					items: [
						item('open', localize('voltTicket.menuOpen', "Open in Tracker"), Codicon.linkExternal),
						item('refresh', localize('voltTicket.menuRefresh', "Read Again"), Codicon.refresh),
						...(branch ? [item('copyBranch', localize('voltTicket.menuBranch', "Copy Branch Name"), Codicon.gitBranch)] : []),
					],
				},
				{
					id: 'link',
					items: [
						item('change', localize('voltTicket.menuChange', "Link Another Ticket"), Codicon.link),
						item('unlink', localize('voltTicket.menuUnlink', "Unlink"), Codicon.close),
					],
				},
			],
			onPick: picked => {
				switch (picked.data) {
					case 'open': void this.commandService.executeCommand(OPEN_TICKET_COMMAND_ID, sessionId); break;
					case 'refresh': void this.tickets.refresh(sessionId, 0); break;
					case 'copyBranch': void this.clipboardService.writeText(branch ?? ''); break;
					case 'change': void this.commandService.executeCommand(LINK_TICKET_COMMAND_ID, sessionId); break;
					case 'unlink': void this.commandService.executeCommand(UNLINK_TICKET_COMMAND_ID, sessionId); break;
				}
			},
		});
	}
}
