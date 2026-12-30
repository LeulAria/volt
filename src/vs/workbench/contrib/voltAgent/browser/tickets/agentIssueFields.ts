/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentIssueFields.css';
import { $, addDisposableListener, append, clearNode, EventType, isAncestor } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IVoltTicketRef, ticketKey, VOLT_TICKET_PROVIDER_LABELS, VoltTicketState, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import {
	IVoltTrackerConnection, IVoltTrackerGrouping, IVoltTrackerIssueChange, IVoltTrackerIssueDetail, IVoltTrackerStatus, IVoltTrackerUser,
	VOLT_TRACKER_CAPABILITIES, VOLT_TRACKER_SHAPES, VoltTrackerGroupingKind,
} from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IVoltMenuHandle, IVoltMenuItem, IVoltMenuSection, showVoltMenu } from '../ui/menu/voltMenu.js';
import { avatarHue, initials } from './agentFleetIssueModel.js';
import { changeIssues } from './agentIssueChangeNotice.js';
import { ticketStateIcon } from './agentTicketActions.js';
import { OPEN_TICKET_PAGE_COMMAND_ID } from './agentTicketPageInput.js';
import { IAgentTrackerService, OPEN_TRACKER_INTEGRATIONS_COMMAND_ID } from './agentTrackers.js';

/** A menu row carries what picking it does. */
type Pick = () => void;

/** One property of the issue: its name, how its value is drawn, and what a press on it does. */
interface IFieldRow {
	readonly id: string;
	readonly label: string;
	/** Draws the value and returns it in words, for the control's accessible name. */
	readonly paint: (value: HTMLElement) => string;
	/** Opens the editor for the value (a menu, or the date field). Without one the row is read-only. */
	readonly edit?: (anchor: HTMLElement) => void;
	/** A read-only value that goes somewhere (the parent issue). */
	readonly follow?: () => void;
}

const SKELETON_ROWS = 4;
const MENU_WIDTH = 260;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Trackers send colours as `#rrggbb`; anything else is not put in a style. */
function safeColor(color: string | undefined): string | undefined {
	return color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : undefined;
}

/** A status's icon, in the tracker's colour for it, else the colour of its kind. */
function statusIcon(status: { readonly category: VoltTicketState; readonly color?: string }): HTMLElement {
	const icon = $(`span.volt-issue-field-status-icon.${status.category}`);
	icon.appendChild(renderIcon(ticketStateIcon(status.category)));
	const color = safeColor(status.color);
	if (color) {
		icon.style.color = color;
	}
	return icon;
}

function labelDot(color: string | undefined): HTMLElement {
	const dot = $('span.volt-issue-field-dot');
	const safe = safeColor(color);
	if (safe) {
		dot.style.backgroundColor = safe;
	}
	return dot;
}

/** Where a person's picture is: the tracker's own URL, else GitHub's avatar for a login. */
function avatarUrl(user: IVoltTrackerUser, ref: IVoltTicketRef): string | undefined {
	if (user.avatarUrl && /^https:\/\//i.test(user.avatarUrl)) {
		return user.avatarUrl;
	}
	if (ref.provider === 'github' && user.login && /^[A-Za-z0-9-]+$/.test(user.login)) {
		return `https://${ref.host || 'github.com'}/${encodeURIComponent(user.login)}.png?size=40`;
	}
	return undefined;
}

/** A person's face: their initials on their own colour, swapped for their picture once it loads. */
function personAvatar(user: IVoltTrackerUser, ref: IVoltTicketRef): HTMLElement {
	const face = $('span.volt-issue-person');
	face.setAttribute('aria-hidden', 'true');
	face.textContent = initials(user.name || user.login || '?');
	face.style.setProperty('--volt-avatar-hue', String(avatarHue(user.login || user.name)));
	const url = avatarUrl(user, ref);
	if (url) {
		const img = $<HTMLImageElement>('img');
		img.alt = '';
		img.referrerPolicy = 'no-referrer';
		img.addEventListener('load', () => face.replaceChildren(img), { once: true });
		img.src = url;
	}
	return face;
}

/** A due date is a day, not a moment: it is kept and shown in UTC so it reads the same everywhere. */
function dayText(at: number): string {
	return new Date(at).toISOString().slice(0, 10);
}

function parseDay(text: string): number | undefined {
	const match = DAY_PATTERN.exec(text);
	if (!match) {
		return undefined;
	}
	const at = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	// 2026-02-31 parses to a day in March: only a day that reads back the same is real.
	return dayText(at) === text ? at : undefined;
}

/**
 * The properties of one issue, each changed in place: a value looks like text until the pointer or
 * the keyboard reaches it, then opens a menu of what the tracker allows. Only what the tracker has
 * is listed, under the tracker's own names.
 */
export class AgentIssueFields extends Disposable {

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	private readonly root: HTMLElement;
	private readonly rowsStore = this._register(new DisposableStore());
	private readonly menu = this._register(new MutableDisposable<IVoltMenuHandle>());
	private readonly dateEditor = this._register(new MutableDisposable<DisposableStore>());

	private ref: IVoltTicketRef | undefined;
	private key: string | undefined;
	/** The page's own rows, filled once per issue and put back after every rebuild. */
	private extraRows: HTMLElement[] = [];
	private rows = new Map<string, IFieldRow>();
	private values = new Map<string, HTMLElement>();
	/** What is on screen, so a change of values repaints in place and only a change of rows rebuilds. */
	private signature: string | undefined;
	private height = -1;
	/** The grouping kinds of containers that are not pinned, asked for once each. */
	private readonly containerKinds = new Map<string, readonly VoltTrackerGroupingKind[] | undefined>();

	constructor(
		container: HTMLElement,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@INotificationService private readonly notifications: INotificationService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		this.root = append(container, $('.volt-issue-fields'));
		this._register(this.trackers.onDidChangeIssues(keys => {
			if (this.key && keys.includes(this.key)) {
				this.render();
			}
		}));
		this._register(this.trackers.onDidChangeConnections(() => this.render()));
		this._register(this.trackers.onDidChangePinned(() => this.render()));
	}

	/** Shows the issue's properties; undefined clears. `extra` rows (Branch, Project) are appended by the page after the tracker's own. */
	setIssue(ref: IVoltTicketRef | undefined, extra?: (addRow: (label: string, fill: (cell: HTMLElement) => void) => void) => void): void {
		this.menu.clear();
		this.dateEditor.clear();
		this.ref = ref;
		this.key = ref ? ticketKey(ref) : undefined;
		this.extraRows = [];
		if (ref) {
			extra?.((label, fill) => {
				const row = $('.volt-issue-field');
				append(row, $('span.key')).textContent = label;
				fill(append(row, $('span.value')));
				this.extraRows.push(row);
			});
		}
		// Another issue: nothing of the last one may be repainted in place.
		this.signature = undefined;
		this.render();
	}

	//#region Rows

	private render(): void {
		const ref = this.ref;
		if (!ref) {
			this.rebuild('', [], false, undefined);
			return;
		}
		const connection = this.trackers.connectionFor(ref);
		// Asking for the issue also starts a read when what is known is stale.
		const issue = this.trackers.issue(ref).value;
		const rows = issue ? this.rowsOf(ref, issue, connection) : [];
		const skeleton = !issue && !!connection;
		const signature = [ticketKey(ref), connection ? 'connected' : 'disconnected', skeleton ? 'skeleton' : '', ...rows.map(row => `${row.id}:${row.label}:${row.edit ? 'edit' : row.follow ? 'follow' : 'read'}`)].join('|');
		this.rows = new Map(rows.map(row => [row.id, row]));
		if (signature === this.signature) {
			for (const row of rows) {
				this.paint(row);
			}
		} else {
			this.signature = signature;
			this.rebuild(signature, rows, skeleton, connection ? undefined : ref);
		}
		this.reportHeight();
	}

	private rebuild(signature: string, rows: readonly IFieldRow[], skeleton: boolean, disconnected: IVoltTicketRef | undefined): void {
		// A rebuild replaces the controls: keep the keyboard where it was.
		const active = this.root.ownerDocument.activeElement;
		const focused = [...this.values].find(([, value]) => value === active)?.[0];
		this.menu.clear();
		this.dateEditor.clear();
		this.rowsStore.clear();
		this.values = new Map();
		this.signature = signature;
		clearNode(this.root);
		for (const row of rows) {
			const el = append(this.root, $('.volt-issue-field'));
			append(el, $('span.key')).textContent = row.label;
			const cell = append(el, $('span.value'));
			let value: HTMLElement;
			if (row.edit || row.follow) {
				const button = value = append(cell, $<HTMLButtonElement>('button.volt-issue-field-button'));
				button.type = 'button';
				if (row.edit) {
					button.setAttribute('aria-haspopup', 'true');
					button.setAttribute('aria-expanded', 'false');
				} else {
					button.classList.add('link');
				}
				// The row is looked up on every press: its closure holds the issue as it is now.
				this.rowsStore.add(addDisposableListener(button, EventType.CLICK, () => {
					const current = this.rows.get(row.id);
					if (current?.edit) {
						current.edit(button);
					} else {
						current?.follow?.();
					}
				}));
			} else {
				value = append(cell, $('span.volt-issue-field-text'));
			}
			this.values.set(row.id, value);
			this.paint(row);
		}
		for (let i = 0; skeleton && i < SKELETON_ROWS; i++) {
			const el = append(this.root, $('.volt-issue-field.skeleton'));
			el.setAttribute('aria-hidden', 'true');
			append(append(el, $('span.key')), $('span.volt-issue-field-bone'));
			append(append(el, $('span.value')), $('span.volt-issue-field-bone.wide'));
		}
		for (const row of this.extraRows) {
			this.root.appendChild(row);
		}
		if (disconnected) {
			const tracker = VOLT_TICKET_PROVIDER_LABELS[disconnected.provider];
			const connect = append(this.root, $<HTMLButtonElement>('button.volt-issue-field-connect'));
			connect.type = 'button';
			connect.textContent = localize('voltIssueFields.connect', "Connect {0} to change this", tracker);
			this.rowsStore.add(addDisposableListener(connect, EventType.CLICK, () => void this.commands.executeCommand(OPEN_TRACKER_INTEGRATIONS_COMMAND_ID, disconnected.provider)));
		}
		if (focused) {
			this.values.get(focused)?.focus();
		}
	}

	private paint(row: IFieldRow): void {
		const value = this.values.get(row.id);
		if (!value) {
			return;
		}
		clearNode(value);
		const words = row.paint(value);
		if (row.edit) {
			value.setAttribute('aria-label', localize('voltIssueFields.change', "{0}: {1}. Change", row.label, words));
		} else if (row.follow) {
			value.setAttribute('aria-label', localize('voltIssueFields.open', "{0}: {1}. Open", row.label, words));
		}
	}

	private reportHeight(): void {
		const height = this.root.offsetHeight;
		if (height !== this.height) {
			this.height = height;
			this._onDidChangeHeight.fire();
		}
	}

	private rowsOf(ref: IVoltTicketRef, issue: IVoltTrackerIssueDetail, connection: IVoltTrackerConnection | undefined): IFieldRow[] {
		const caps = VOLT_TRACKER_CAPABILITIES[ref.provider];
		const shape = VOLT_TRACKER_SHAPES[ref.provider];
		const containerId = issue.container?.id;
		const editable = !!connection;
		const rows: IFieldRow[] = [];
		const muted = (value: HTMLElement, text: string): string => {
			append(value, $('span.muted')).textContent = text;
			return text;
		};
		const kinds = this.groupingKinds(connection, issue);

		// On Trello the list a card stands in is its status: the List row below is the one to change.
		if (!kinds.includes('list')) {
			rows.push({
				id: 'status',
				label: localize('voltIssueFields.status', "Status"),
				paint: value => {
					value.appendChild(statusIcon(issue.status));
					append(value, $('span')).textContent = issue.status.name;
					return issue.status.name;
				},
				edit: editable && caps.supportsStatusUpdates ? anchor => this.pickStatus(anchor, ref) : undefined,
			});
		}

		if (caps.supportsAssignees) {
			const many = caps.supportsMultipleAssignees;
			rows.push({
				id: 'assignees',
				label: ref.provider === 'trello' ? localize('voltIssueFields.members', "Members") : many ? localize('voltIssueFields.assignees', "Assignees") : localize('voltIssueFields.assignee', "Assignee"),
				paint: value => {
					if (!issue.assigneeUsers.length) {
						return muted(value, localize('voltIssueFields.unassigned', "Unassigned"));
					}
					// Each person with their face before their name, as the picker shows them.
					for (const user of issue.assigneeUsers) {
						const person = append(value, $('span.volt-issue-field-person'));
						person.appendChild(personAvatar(user, ref));
						append(person, $('span')).textContent = user.name;
					}
					return issue.assigneeUsers.map(user => user.name).join(', ');
				},
				edit: editable && connection && containerId ? anchor => this.pickAssignees(anchor, ref, connection, containerId, many) : undefined,
			});
		}

		if (caps.supportsPriorities) {
			rows.push({
				id: 'priority',
				label: localize('voltIssueFields.priority', "Priority"),
				paint: value => {
					if (!issue.priority || issue.priority.rank === undefined) {
						return muted(value, issue.priority?.name ?? localize('voltIssueFields.noPriority', "No priority"));
					}
					append(value, $('span')).textContent = issue.priority.name;
					return issue.priority.name;
				},
				edit: editable && connection && containerId ? anchor => this.pickPriority(anchor, ref, connection, containerId) : undefined,
			});
		}

		if (caps.supportsLabels) {
			rows.push({
				id: 'labels',
				label: localize('voltIssueFields.labels', "Labels"),
				paint: value => {
					if (!issue.labelItems.length) {
						return muted(value, localize('voltIssueFields.none', "None"));
					}
					for (const label of issue.labelItems) {
						const chip = append(value, $('span.volt-issue-field-label'));
						chip.appendChild(labelDot(label.color));
						append(chip, $('span')).textContent = label.name;
					}
					return issue.labelItems.map(label => label.name).join(', ');
				},
				edit: editable && connection && containerId ? anchor => this.pickLabels(anchor, ref, connection, containerId) : undefined,
			});
		}

		// One row per grouping the container has, in the order the tracker nests them.
		for (const level of shape.groupings) {
			if (!kinds.includes(level.kind)) {
				continue;
			}
			const current = issue.groupings.find(grouping => grouping.kind === level.kind);
			rows.push({
				id: `grouping:${level.kind}`,
				label: level.singular,
				paint: value => {
					if (!current) {
						return muted(value, localize('voltIssueFields.none', "None"));
					}
					append(value, $('span')).textContent = current.name;
					return current.name;
				},
				edit: editable && connection && containerId ? anchor => this.pickGrouping(anchor, ref, connection, containerId, level.kind, level.singular) : undefined,
			});
		}

		if (caps.supportsDueDates) {
			rows.push({
				id: 'due',
				label: localize('voltIssueFields.due', "Due date"),
				paint: value => {
					if (issue.dueAt === undefined) {
						return muted(value, localize('voltIssueFields.noDue', "None"));
					}
					const text = new Date(issue.dueAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
					const date = append(value, $('span'));
					date.textContent = text;
					// A day that has gone by on an issue still open is the one date worth a colour.
					const overdue = issue.dueAt + 24 * 60 * 60 * 1000 < Date.now() && (issue.status.category === 'open' || issue.status.category === 'started');
					date.classList.toggle('overdue', overdue);
					return text;
				},
				edit: editable ? anchor => this.editDueDate(anchor, ref) : undefined,
			});
		}

		if (issue.type) {
			const type = issue.type;
			rows.push({
				id: 'type',
				label: localize('voltIssueFields.type', "Type"),
				paint: value => value.textContent = type,
			});
		}

		if (issue.parent) {
			const parent = issue.parent;
			const text = `${parent.label} ${parent.title}`.trim();
			rows.push({
				id: 'parent',
				label: localize('voltIssueFields.parent', "Part of"),
				paint: value => {
					append(value, $('span')).textContent = text;
					return text;
				},
				follow: parent.ref ? () => void this.commands.executeCommand(OPEN_TICKET_PAGE_COMMAND_ID, { ref: parent.ref }) : undefined,
			});
		}

		if (issue.children.length) {
			const done = issue.children.filter(child => child.state === 'done' || child.state === 'canceled').length;
			rows.push({
				id: 'children',
				label: ref.provider === 'jira' ? localize('voltIssueFields.childIssues', "Child issues") : localize('voltIssueFields.subIssues', "Sub-issues"),
				paint: value => value.textContent = done
					? localize('voltIssueFields.childrenDone', "{0} of {1} done", done, issue.children.length)
					: String(issue.children.length),
			});
		}
		return rows;
	}

	/**
	 * The groupings the issue's container has. A pinned container says; for another one the
	 * tracker is asked once, and until it answers the rows are the groupings the issue is in.
	 */
	private groupingKinds(connection: IVoltTrackerConnection | undefined, issue: IVoltTrackerIssueDetail): readonly VoltTrackerGroupingKind[] {
		const own = issue.groupings.map(grouping => grouping.kind);
		const containerId = issue.container?.id;
		if (!connection || !containerId) {
			return own;
		}
		const pinned = this.trackers.pinned(connection.id).find(container => container.id === containerId);
		if (pinned) {
			return [...new Set([...pinned.groupingKinds, ...own])];
		}
		const cacheKey = `${connection.id}\n${containerId}`;
		if (!this.containerKinds.has(cacheKey)) {
			this.containerKinds.set(cacheKey, undefined);
			this.trackers.containers(connection.id).then(containers => {
				const kinds = containers.find(container => container.id === containerId)?.groupingKinds;
				if (kinds && !this._store.isDisposed) {
					this.containerKinds.set(cacheKey, kinds);
					this.render();
				}
			}, () => { /* The rows stay the groupings the issue is in. */ });
		}
		return [...new Set([...(this.containerKinds.get(cacheKey) ?? []), ...own])];
	}

	//#endregion

	//#region Changes

	/** Sends one change. The service shows it at once and takes it back if the tracker refuses; the refusal is said once, with Retry. */
	private change(ref: IVoltTicketRef, change: IVoltTrackerIssueChange): void {
		void changeIssues(this.trackers, this.notifications, [{ ref, label: this.currentIssue(ref)?.label ?? ref.id, change }]);
	}

	private currentIssue(ref: IVoltTicketRef): IVoltTrackerIssueDetail | undefined {
		return this.trackers.issue(ref).value;
	}

	private showMenu(anchor: HTMLElement, ariaLabel: string, sections: () => Promise<readonly IVoltMenuSection<Pick>[]> | readonly IVoltMenuSection<Pick>[], searchPlaceholder?: string): void {
		this.dateEditor.clear();
		const load = async (): Promise<readonly IVoltMenuSection<Pick>[]> => {
			try {
				return await sections();
			} catch (err) {
				// The choices could not be read: say why in the menu instead of leaving it empty.
				return [{ id: 'problem', items: [], emptyMessage: voltTicketErrorMessage(err) }];
			}
		};
		this.menu.value = showVoltMenu<Pick>(this.contextViewService, {
			anchor,
			ariaLabel,
			width: MENU_WIDTH,
			search: searchPlaceholder ? { placeholder: searchPlaceholder } : undefined,
			sections: load,
			onPick: item => item.data(),
			onHide: () => {
				// Closing hands the keyboard back to the value, unless the user went elsewhere.
				const active = anchor.ownerDocument.activeElement;
				if (anchor.isConnected && (!active || active === anchor.ownerDocument.body || !isAncestor(active, this.root.ownerDocument.body))) {
					anchor.focus();
				}
			},
		});
	}

	private pickStatus(anchor: HTMLElement, ref: IVoltTicketRef): void {
		const item = (status: IVoltTrackerStatus, current: boolean): IVoltMenuItem<Pick> => ({
			id: status.id,
			label: status.name,
			icon: () => statusIcon(status),
			checked: current,
			data: () => {
				if (!current) {
					this.change(ref, { statusId: status.id });
				}
			},
		});
		this.showMenu(anchor, localize('voltIssueFields.status.aria', "Change status"), () => {
			const issue = this.currentIssue(ref);
			if (!issue) {
				return [];
			}
			// Where it stands comes first, though it is not somewhere it can move to.
			const others = issue.transitions.filter(status => status.id !== issue.status.id);
			return [{ id: 'statuses', items: [item(issue.status, true), ...others.map(status => item(status, false))] }];
		});
	}

	private pickAssignees(anchor: HTMLElement, ref: IVoltTicketRef, connection: IVoltTrackerConnection, containerId: string, many: boolean): void {
		// With several assignees the menu stays open and every toggle sends the whole new set.
		const chosen = new Map<string, IVoltTrackerUser>((this.currentIssue(ref)?.assigneeUsers ?? []).map(user => [user.id, user]));
		const set = (users: readonly IVoltTrackerUser[]) => {
			chosen.clear();
			for (const user of users) {
				chosen.set(user.id, user);
			}
			this.change(ref, { assigneeIds: users.map(user => user.id) });
			if (many) {
				this.menu.value?.refresh();
			}
		};
		const toggle = (user: IVoltTrackerUser) => {
			if (!many) {
				if (!chosen.has(user.id) || chosen.size > 1) {
					set([user]);
				}
				return;
			}
			const next = new Map(chosen);
			if (!next.delete(user.id)) {
				next.set(user.id, user);
			}
			set([...next.values()]);
		};
		this.showMenu(anchor, localize('voltIssueFields.assignee.aria', "Change who it is assigned to"), async () => {
			const meta = await this.trackers.containerMeta(connection.id, containerId);
			// Someone assigned who has since left the member list can still be taken off.
			const members = [...meta.members, ...[...chosen.values()].filter(user => !meta.members.some(member => member.id === user.id))];
			const me = connection.account && members.find(member => member.id === connection.account!.id);
			const top: IVoltMenuItem<Pick>[] = [];
			if (me) {
				top.push({
					id: 'me', label: localize('voltIssueFields.assignMe', "Assign to me"), icon: () => personAvatar(me, ref), alwaysShow: false,
					checked: many ? chosen.has(me.id) : undefined, keepOpen: many, data: () => toggle(me),
				});
			}
			top.push({
				id: 'none', label: localize('voltIssueFields.unassigned', "Unassigned"), icon: Codicon.circleSlash,
				checked: chosen.size === 0, keepOpen: many,
				data: () => {
					if (chosen.size) {
						set([]);
					}
				},
			});
			return [
				{ id: 'top', items: top },
				{
					id: 'members',
					emptyMessage: localize('voltIssueFields.noMembers', "No one to assign"),
					items: members.map((user): IVoltMenuItem<Pick> => ({
						id: user.id,
						label: user.name,
						detail: user.login && user.login !== user.name ? user.login : undefined,
						keywords: user.login,
						icon: () => personAvatar(user, ref),
						checked: chosen.has(user.id),
						keepOpen: many,
						data: () => toggle(user),
					})),
				},
			];
		}, localize('voltIssueFields.assignee.search', "Search people"));
	}

	private pickPriority(anchor: HTMLElement, ref: IVoltTicketRef, connection: IVoltTrackerConnection, containerId: string): void {
		this.showMenu(anchor, localize('voltIssueFields.priority.aria', "Change priority"), async () => {
			const meta = await this.trackers.containerMeta(connection.id, containerId);
			const currentId = this.currentIssue(ref)?.priority?.id;
			const ranked = meta.priorities.filter(priority => priority.rank !== undefined).sort((a, b) => a.rank! - b.rank!);
			// "No priority" is the tracker's own choice where it has one (Linear); Linear always has it.
			const none = meta.priorities.find(priority => priority.rank === undefined);
			const items: IVoltMenuItem<Pick>[] = [];
			if (none) {
				items.push({ id: none.id, label: none.name, checked: currentId === none.id, data: () => currentId !== none.id && this.change(ref, { priorityId: none.id }) });
			} else if (ref.provider === 'linear') {
				items.push({ id: 'none', label: localize('voltIssueFields.noPriority', "No priority"), checked: currentId === undefined, data: () => currentId !== undefined && this.change(ref, { priorityId: null }) });
			}
			for (const priority of ranked) {
				items.push({ id: priority.id, label: priority.name, checked: currentId === priority.id, data: () => currentId !== priority.id && this.change(ref, { priorityId: priority.id }) });
			}
			return [{ id: 'priorities', items, emptyMessage: localize('voltIssueFields.noPriorities', "No priorities") }];
		});
	}

	private pickLabels(anchor: HTMLElement, ref: IVoltTicketRef, connection: IVoltTrackerConnection, containerId: string): void {
		const chosen = new Set((this.currentIssue(ref)?.labelItems ?? []).map(label => label.id));
		this.showMenu(anchor, localize('voltIssueFields.labels.aria', "Change labels"), async () => {
			const meta = await this.trackers.containerMeta(connection.id, containerId);
			const issueLabels = this.currentIssue(ref)?.labelItems ?? [];
			const labels = [...meta.labels, ...issueLabels.filter(label => !meta.labels.some(known => known.id === label.id))];
			return [{
				id: 'labels',
				emptyMessage: localize('voltIssueFields.noLabels', "No labels"),
				items: labels.map((label): IVoltMenuItem<Pick> => ({
					id: label.id,
					label: label.name,
					icon: () => labelDot(label.color),
					checked: chosen.has(label.id),
					keepOpen: true,
					data: () => {
						if (chosen.delete(label.id)) {
							this.change(ref, { removeLabelIds: [label.id] });
						} else {
							chosen.add(label.id);
							this.change(ref, { addLabelIds: [label.id] });
						}
						this.menu.value?.refresh();
					},
				})),
			}];
		}, localize('voltIssueFields.labels.search', "Search labels"));
	}

	private pickGrouping(anchor: HTMLElement, ref: IVoltTicketRef, connection: IVoltTrackerConnection, containerId: string, kind: VoltTrackerGroupingKind, noun: string): void {
		const phaseOrder = (grouping: IVoltTrackerGrouping) => grouping.phase === 'current' ? 0 : grouping.phase === 'upcoming' ? 1 : grouping.phase === 'past' ? 3 : 2;
		const phaseWord = (grouping: IVoltTrackerGrouping) => grouping.phase === 'current' ? localize('voltIssueFields.current', "Current")
			: grouping.phase === 'upcoming' ? localize('voltIssueFields.upcoming', "Upcoming")
				: grouping.phase === 'past' ? localize('voltIssueFields.past', "Past") : undefined;
		this.showMenu(anchor, localize('voltIssueFields.grouping.aria', "Change {0}", noun), async () => {
			const all = await this.trackers.groupings(connection.id, containerId, kind);
			const currentId = this.currentIssue(ref)?.groupings.find(grouping => grouping.kind === kind)?.id;
			// Stable within a phase: the tracker's own order is kept.
			const sorted = all.map((grouping, index) => ({ grouping, index })).sort((a, b) => phaseOrder(a.grouping) - phaseOrder(b.grouping) || a.index - b.index).map(entry => entry.grouping);
			const items: IVoltMenuItem<Pick>[] = [];
			// A Trello card always stands in a list: there is no "None" to move it to.
			if (kind !== 'list') {
				items.push({ id: 'none', label: localize('voltIssueFields.none', "None"), checked: currentId === undefined, data: () => currentId !== undefined && this.change(ref, { grouping: { kind, id: null } }) });
			}
			for (const grouping of sorted) {
				items.push({
					id: grouping.id,
					label: grouping.name,
					detail: [grouping.label, phaseWord(grouping)].filter(Boolean).join(' \u00b7 ') || undefined,
					keywords: grouping.label,
					checked: grouping.id === currentId,
					data: () => grouping.id !== currentId && this.change(ref, { grouping: { kind, id: grouping.id } }),
				});
			}
			return [{ id: 'groupings', items }];
		}, localize('voltIssueFields.grouping.search', "Search"));
	}

	/** The date is typed where it stands: a field takes the value's place until Enter or Escape. */
	private editDueDate(anchor: HTMLElement, ref: IVoltTicketRef): void {
		this.menu.clear();
		const cell = anchor.parentElement;
		if (!cell) {
			return;
		}
		const store = new DisposableStore();
		const host = $('.volt-issue-field-date');
		const input = store.add(new InputBox(host, this.contextViewService, {
			inputBoxStyles: defaultInputBoxStyles,
			placeholder: localize('voltIssueFields.due.placeholder', "YYYY-MM-DD"),
			ariaLabel: localize('voltIssueFields.due.aria', "Due date, as YYYY-MM-DD. Empty clears it."),
			validationOptions: {
				validation: value => !value.trim() || parseDay(value.trim()) !== undefined ? null : { content: localize('voltIssueFields.due.invalid', "Enter a date as YYYY-MM-DD, or leave it empty to clear it."), type: MessageType.ERROR },
			},
		}));
		const before = this.currentIssue(ref)?.dueAt;
		input.value = before === undefined ? '' : dayText(before);
		let closed = false;
		const close = (refocus: boolean) => {
			if (closed) {
				return;
			}
			closed = true;
			this.dateEditor.clear();
			if (refocus && anchor.isConnected) {
				anchor.focus();
			}
		};
		store.add({
			dispose: () => {
				closed = true;
				host.remove();
				anchor.classList.remove('editing');
				// Whatever changed while the field was open shows now.
				const row = this.rows.get('due');
				if (row && anchor.isConnected) {
					this.paint(row);
				}
			}
		});
		store.add(addDisposableListener(input.inputElement, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Escape)) {
				event.preventDefault();
				event.stopPropagation();
				close(true);
			} else if (event.equals(KeyCode.Enter)) {
				event.preventDefault();
				event.stopPropagation();
				const text = input.value.trim();
				const at = text ? parseDay(text) : null;
				if (at === undefined) {
					input.validate();
					return;
				}
				close(true);
				if ((at ?? undefined) !== before) {
					this.change(ref, { dueAt: at });
				}
			}
		}));
		// Leaving the field is not a commit: only Enter changes the tracker.
		store.add(addDisposableListener(input.inputElement, EventType.BLUR, () => close(false)));
		// The button keeps its place in the row (hidden) so the row does not move.
		anchor.classList.add('editing');
		cell.appendChild(host);
		this.dateEditor.value = store;
		input.focus();
		input.select();
	}

	//#endregion
}
