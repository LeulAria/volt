/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { ITasksCard, ITasksCardDelegate, ITasksCardItem, ITodoOutcome } from '../chrome/agentTimeline.js';
import { bindTruncatedHoverTooltip, setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createHomeNewChatIcon, createHomeSubagentIcon } from '../home/agentHomeIcons.js';
import { formatChangeStats } from '../../common/fileChangePreviewModel.js';
import { canDelegateTask, dropTaskLabel, moveTaskLabel, reorderableLabels } from './agentTasksModel.js';

/** The one thing a finished to-do produced, opened beside the chat when its outcome is clicked. */
export type TaskOutcomeTarget =
	| { readonly kind: 'file'; readonly path: string }
	| { readonly kind: 'canvas'; readonly id: string };

/** What the card's rows can do beyond showing the list (the chat's own composer gives them). */
export interface ITasksCardActions {
	/** Hands the task to a subagent or a new chat. Resolves false when it could not start. */
	delegate(item: ITasksCardItem, kind: 'subagent' | 'chat', card: ITasksCard): Promise<boolean>;
	/** Opens the chat of the agent a task was handed to. */
	openDelegate(taskId: string): void;
	/** The user put the open tasks in this order. */
	reorder(labels: readonly string[]): void;
}

const TASK_DRAG_MIME = 'application/vnd.volt.task';

function clearDropMarks(list: HTMLElement): void {
	for (const row of list.children) {
		row.classList.remove('drop-before', 'drop-after');
	}
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A check for a done to-do, a ring with a dot for the one in progress, an empty ring for the rest. */
function createTaskMark(doc: Document, state: ITasksCardItem['state']): SVGSVGElement {
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 14 14');
	svg.setAttribute('width', '14');
	svg.setAttribute('height', '14');
	svg.setAttribute('aria-hidden', 'true');
	if (state === 'done') {
		const check = doc.createElementNS(SVG_NS, 'path');
		check.setAttribute('d', 'M2.75 7.25L5.75 10.25L11.25 3.75');
		check.setAttribute('fill', 'none');
		check.setAttribute('stroke', 'currentColor');
		check.setAttribute('stroke-width', '1.5');
		check.setAttribute('stroke-linecap', 'round');
		check.setAttribute('stroke-linejoin', 'round');
		svg.appendChild(check);
		return svg;
	}
	const ring = doc.createElementNS(SVG_NS, 'circle');
	ring.setAttribute('cx', '7');
	ring.setAttribute('cy', '7');
	ring.setAttribute('r', '6');
	ring.setAttribute('fill', 'none');
	ring.setAttribute('stroke', 'currentColor');
	ring.setAttribute('stroke-width', '1.25');
	svg.appendChild(ring);
	if (state === 'current') {
		const dot = doc.createElementNS(SVG_NS, 'circle');
		dot.setAttribute('cx', '7');
		dot.setAttribute('cy', '7');
		dot.setAttribute('r', '2.25');
		dot.setAttribute('fill', 'currentColor');
		svg.appendChild(dot);
	}
	return svg;
}

/** An open card closes like a popover: a press outside it or Escape. */
export function closeOnOutsideClick(element: HTMLElement, close: () => void): IDisposable {
	const store = new DisposableStore();
	const doc = element.ownerDocument;
	store.add(addDisposableListener(doc, 'pointerdown', e => {
		if (!(e.target instanceof Node) || !element.contains(e.target)) {
			close();
		}
	}, true));
	store.add(addDisposableListener(doc, 'keydown', e => {
		if (e.key === 'Escape' && !e.defaultPrevented) {
			close();
		}
	}));
	return store;
}

/**
 * The agent's to-dos above the composer's chips, a card like Context Usage: one line
 * ("Tasks <current> 1/4 ====") that opens into the whole list with each to-do's state and time.
 */
export class AgentTasksCard extends Disposable {

	readonly element: HTMLElement;

	private readonly listeners = this._register(new DisposableStore());
	private card: ITasksCard | undefined;
	private signature = '';
	private expanded = false;
	/** Rows whose Run in subagent / new chat was clicked: their buttons wait for the other agent to start. */
	private readonly starting = new Set<string>();
	/** The row to focus after a redraw (it moved with Alt+Up / Alt+Down). */
	private focusLabel: string | undefined;

	/**
	 * `onOpen`: without it a to-do's outcome is plain text. `actions`: without them rows offer no
	 * hand-over and cannot be reordered (the browser dock's copy of the card).
	 */
	constructor(private readonly onDidChangeVisibility: () => void, private readonly onOpen?: (target: TaskOutcomeTarget) => void, private readonly actions?: ITasksCardActions) {
		super();
		this.element = $('.volt-agent-tasks-card.hidden');
	}

	get visible(): boolean {
		return !!this.card;
	}

	set(card: ITasksCard | undefined): void {
		const signature = card ? JSON.stringify([card.live, !!card.updating, card.order, !!card.reorderable, card.items]) : '';
		for (const label of this.starting) {
			// The other agent started (or the row went): the row shows its line instead of the buttons.
			const item = card?.items.find(other => other.label === label);
			if (!item || !canDelegateTask(item)) {
				this.starting.delete(label);
			}
		}
		if (signature === this.signature) {
			return;
		}
		const wasVisible = !!this.card;
		this.signature = signature;
		this.card = card;
		this.render();
		if (wasVisible !== !!card) {
			this.onDidChangeVisibility();
		}
	}

	private render(): void {
		this.listeners.clear();
		this.element.replaceChildren();
		const card = this.card;
		this.element.classList.toggle('hidden', !card);
		if (!card) {
			return;
		}
		this.element.classList.toggle('expanded', this.expanded);
		this.element.classList.toggle('live', card.live);
		// A steer went in and the agent has not updated its list yet: the line says so and the dashes pulse.
		const updating = !!card.updating;
		this.element.classList.toggle('updating', updating);
		// The card keeps its header line in the composer; the panel opens up over the chat as a popover.
		const panel = append(this.element, $('.volt-agent-tasks-panel'));
		const head = append(panel, $('button.volt-agent-tasks-head')) as HTMLButtonElement;
		head.type = 'button';
		head.setAttribute('aria-expanded', String(this.expanded));
		const progress = localize('voltAgent.tasks.progress', "{0} of {1} tasks done", card.done, card.total);
		const updatingLabel = localize('voltAgent.tasks.updating', "Updating tasks…");
		head.setAttribute('aria-label', updating
			? localize('voltAgent.tasks.ariaCurrent', "Tasks: {0}, {1}", updatingLabel, progress)
			: card.current
				? localize('voltAgent.tasks.ariaCurrent', "Tasks: {0}, {1}", card.current, progress)
				: localize('voltAgent.tasks.aria', "Tasks: {0}", progress));
		append(head, $('span.volt-agent-tasks-icon')).appendChild(renderIcon(Codicon.checklist));
		append(head, $('span.volt-agent-tasks-title')).textContent = localize('voltAgent.tasks.title', "Tasks");
		const current = append(head, $('span.volt-agent-tasks-current'));
		const summary = updating ? updatingLabel : card.current;
		current.textContent = summary ?? localize('voltAgent.tasks.allDone', "All tasks done");
		// The to-do being worked on shimmers, as the transcript's live line does; so does "Updating tasks…".
		const working = updating || card.live && card.items.some(item => item.state === 'current' && item.label === card.current);
		current.classList.toggle('shimmer', working);
		if (summary) {
			this.listeners.add(bindTruncatedHoverTooltip(current, summary));
		}
		// How the open tasks may run: a quiet "Sequential", or a grip saying they can be dragged.
		const reorderable = !!card.reorderable && !!this.actions;
		if (card.order === 'sequential') {
			const order = append(head, $('span.volt-agent-tasks-order'));
			order.textContent = localize('voltAgent.tasks.sequential', "Sequential");
			setAgentTooltip(order, localize('voltAgent.tasks.sequentialTip', "The agent said each task needs the one before it"));
		} else if (reorderable) {
			const order = append(head, $('span.volt-agent-tasks-order.reorder'));
			order.appendChild(renderIcon(Codicon.gripper));
			append(order, $('span')).textContent = localize('voltAgent.tasks.reorder', "Reorder");
			setAgentTooltip(order, localize('voltAgent.tasks.reorderTip', "Open the list and drag the open tasks (or Alt+Up / Alt+Down) to change the order the agent works in"));
		}
		append(head, $('span.volt-agent-tasks-count')).textContent = `${card.done}/${card.total}`;
		const bar = append(head, $('span.volt-agent-tasks-bar'));
		bar.setAttribute('aria-hidden', 'true');
		for (const item of card.items) {
			append(bar, $(`span.volt-agent-tasks-seg.${item.state}${item.delegate?.state === 'running' ? '.delegated' : ''}`));
		}
		append(head, $('span.volt-agent-tasks-chevron')).appendChild(renderIcon(this.expanded ? Codicon.chevronDown : Codicon.chevronUp));
		this.listeners.add(addDisposableListener(head, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.expanded = !this.expanded;
			this.render();
		}));
		if (!this.expanded) {
			return;
		}
		this.listeners.add(closeOnOutsideClick(this.element, () => {
			this.expanded = false;
			this.render();
		}));
		const list = append(panel, $('ul.volt-agent-tasks-list'));
		const movable = reorderable ? reorderableLabels(card.items) : [];
		for (const item of card.items) {
			const row = append(list, $(`li.volt-agent-tasks-item.${item.state}`));
			row.dataset.label = item.label;
			append(row, $('span.volt-agent-tasks-mark')).appendChild(createTaskMark(row.ownerDocument, item.state));
			const label = append(row, $('span.volt-agent-tasks-label'));
			label.textContent = item.label;
			label.classList.toggle('shimmer', card.live && item.state === 'current');
			this.listeners.add(bindTruncatedHoverTooltip(label, item.label));
			if (item.delegate) {
				this.renderDelegate(row, item.delegate);
			} else if (item.outcome) {
				this.renderOutcome(row, item.outcome);
			}
			if (item.time) {
				append(row, $('span.volt-agent-tasks-time')).textContent = item.time;
			}
			if (this.actions && canDelegateTask(item)) {
				this.renderHandOver(row, item, card);
			}
			if (movable.includes(item.label)) {
				this.makeMovable(row, list, item.label, movable);
			}
		}
		const focus = this.focusLabel;
		this.focusLabel = undefined;
		if (focus !== undefined) {
			[...list.children].find((row): row is HTMLElement => isHTMLElement(row) && row.dataset.label === focus)?.focus();
		}
	}

	/** "Run in subagent" and "Run in new chat", shown on the row's hover or focus. */
	private renderHandOver(row: HTMLElement, item: ITasksCardItem, card: ITasksCard): void {
		const actions = this.actions!;
		const box = append(row, $('span.volt-agent-tasks-actions'));
		const starting = this.starting.has(item.label);
		const add = (kind: 'subagent' | 'chat') => {
			const title = kind === 'subagent'
				? localize('voltAgent.tasks.runInSubagent', "Run in subagent")
				: localize('voltAgent.tasks.runInChat', "Run in new chat");
			const detail = kind === 'subagent'
				? localize('voltAgent.tasks.runInSubagentDetail', "Another agent takes it while this chat goes on")
				: localize('voltAgent.tasks.runInChatDetail', "A chat of its own, in the same checkout");
			const button = this.listeners.add(createVoltButton(box, 'outline', { ariaLabel: `${title}: ${detail}` }));
			button.element.classList.add('volt-agent-tasks-action', kind);
			// The sidebar's own icons: the paper plane of New Chat, and an agent handing work to two others.
			button.element.appendChild(kind === 'subagent' ? createHomeSubagentIcon() : createHomeNewChatIcon());
			button.enabled = !starting;
			setAgentTooltip(button.element, title, undefined, { label: detail });
			this.listeners.add(button.onDidClick(e => {
				e?.stopPropagation();
				if (this.starting.has(item.label)) {
					return;
				}
				this.starting.add(item.label);
				this.render();
				void actions.delegate(item, kind, card).then(ok => {
					if (!ok && this.starting.delete(item.label)) {
						this.render();
					}
				});
			}));
		};
		add('subagent');
		add('chat');
	}

	/** "Running in <agent>" (opens its chat), "Done by <agent>" or "<agent> stopped". */
	private renderDelegate(row: HTMLElement, delegate: ITasksCardDelegate): void {
		const el = append(row, $(`span.volt-agent-tasks-delegate.${delegate.state}`));
		const text = delegate.state === 'running'
			? localize('voltAgent.tasks.runningIn', "Running in {0}", delegate.title)
			: delegate.state === 'done'
				? localize('voltAgent.tasks.doneBy', "Done by {0}", delegate.title)
				: localize('voltAgent.tasks.stoppedIn', "Stopped in {0}", delegate.title);
		const tooltip = delegate.result ? `${text}\n${delegate.result}` : text;
		const actions = this.actions;
		if (!actions) {
			el.textContent = text;
			setAgentTooltip(el, tooltip);
			return;
		}
		const link = append(el, $('button.volt-agent-tasks-outcome-link')) as HTMLButtonElement;
		link.type = 'button';
		link.textContent = text;
		setAgentTooltip(link, tooltip);
		this.listeners.add(addDisposableListener(link, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			actions.openDelegate(delegate.taskId);
		}));
	}

	/** An open task the user can drag, or move with Alt+Up / Alt+Down while it has focus. */
	private makeMovable(row: HTMLElement, list: HTMLElement, label: string, labels: readonly string[]): void {
		const actions = this.actions!;
		row.classList.add('movable');
		row.tabIndex = 0;
		row.draggable = true;
		row.setAttribute('aria-roledescription', localize('voltAgent.tasks.movableRole', "movable task"));
		const commit = (next: string[] | undefined, focus?: string) => {
			if (next) {
				this.focusLabel = focus;
				actions.reorder(next);
			}
		};
		this.listeners.add(addDisposableListener(row, 'keydown', e => {
			if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
				e.preventDefault();
				e.stopPropagation();
				commit(moveTaskLabel(labels, label, e.key === 'ArrowUp' ? -1 : 1), label);
			}
		}));
		this.listeners.add(addDisposableListener(row, 'dragstart', e => {
			e.dataTransfer?.setData(TASK_DRAG_MIME, label);
			if (e.dataTransfer) {
				e.dataTransfer.effectAllowed = 'move';
			}
			row.classList.add('dragging');
		}));
		this.listeners.add(addDisposableListener(row, 'dragend', () => {
			row.classList.remove('dragging');
			clearDropMarks(list);
		}));
		this.listeners.add(addDisposableListener(row, 'dragover', e => {
			if (!e.dataTransfer?.types.includes(TASK_DRAG_MIME)) {
				return;
			}
			e.preventDefault();
			e.dataTransfer.dropEffect = 'move';
			const after = e.offsetY > row.offsetHeight / 2;
			clearDropMarks(list);
			row.classList.add(after ? 'drop-after' : 'drop-before');
		}));
		this.listeners.add(addDisposableListener(row, 'dragleave', () => row.classList.remove('drop-before', 'drop-after')));
		this.listeners.add(addDisposableListener(row, 'drop', e => {
			const dragged = e.dataTransfer?.getData(TASK_DRAG_MIME);
			if (!dragged) {
				return;
			}
			e.preventDefault();
			const after = row.classList.contains('drop-after');
			clearDropMarks(list);
			const before = after ? labels[labels.indexOf(label) + 1] : label;
			commit(dropTaskLabel(labels, dragged, before === dragged ? labels[labels.indexOf(dragged) + 1] : before));
		}));
	}

	/** "New design: Onboarding · App.tsx +120 -8", quiet beside the label; a single file or canvas opens. */
	private renderOutcome(row: HTMLElement, outcome: ITodoOutcome): void {
		const el = append(row, $('span.volt-agent-tasks-outcome'));
		const part = (text: string, target: TaskOutcomeTarget | undefined, tooltip?: string) => {
			if (el.childElementCount) {
				append(el, $('span.volt-agent-tasks-outcome-sep')).textContent = '\u00b7';
			}
			const onOpen = this.onOpen;
			if (!target || !onOpen) {
				append(el, $('span.volt-agent-tasks-outcome-text')).textContent = text;
				return;
			}
			const link = append(el, $('button.volt-agent-tasks-outcome-link')) as HTMLButtonElement;
			link.type = 'button';
			link.textContent = text;
			if (tooltip) {
				setAgentTooltip(link, tooltip);
			} else {
				this.listeners.add(bindTruncatedHoverTooltip(link, text));
			}
			this.listeners.add(addDisposableListener(link, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				onOpen(target);
			}));
		};
		if (outcome.canvas) {
			const title = outcome.canvas.title || localize('voltAgent.tasks.untitledDesign', "Untitled");
			part(outcome.canvas.created
				? localize('voltAgent.tasks.newDesign', "New design: {0}", title)
				: localize('voltAgent.tasks.design', "Design: {0}", title), { kind: 'canvas', id: outcome.canvas.id });
		}
		if (outcome.file) {
			part(basename(outcome.file.path), { kind: 'file', path: outcome.file.path }, outcome.file.path);
		} else if (outcome.files) {
			part(localize('voltAgent.tasks.files', "{0} files", outcome.files), undefined);
		}
		const stats = formatChangeStats(outcome.additions, outcome.deletions);
		if (stats.added) {
			append(el, $('span.volt-agent-tasks-outcome-add')).textContent = stats.added;
		}
		if (stats.removed) {
			append(el, $('span.volt-agent-tasks-outcome-del')).textContent = stats.removed;
		}
	}
}
