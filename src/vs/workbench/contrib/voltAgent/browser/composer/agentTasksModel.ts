/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAgentTaskMeta, taskMetaKey } from '../../../../services/voltRuntime/common/jobs/agentTaskMeta.js';
import { ITasksCard, ITasksCardDelegate, ITasksCardItem } from '../chrome/agentTimeline.js';

/**
 * The Tasks card's own layer over the agent's list: which tasks the agent said stand alone, the
 * ones the user handed to another agent, and the order the user dragged the open ones into. Pure
 * rules (and the notes the agents read); the editor keeps the state and the card draws it.
 */

/** A to-do the user handed to another agent: kept by the window, matched to the list by its text. */
export interface ITaskDelegation extends ITasksCardDelegate {
	/** {@link taskMetaKey} of the task's text when it was handed over. */
	readonly key: string;
	readonly label: string;
	readonly at: number;
}

export interface ITasksCardLayer {
	readonly meta?: IAgentTaskMeta;
	readonly delegations?: readonly ITaskDelegation[];
	/** The open tasks' labels in the order the user dragged them into. */
	readonly order?: readonly string[];
}

/**
 * The card with the layer applied. A task another agent finished reads done even while the agent's
 * own list still says pending (it marks it done once it hears), and the open tasks follow the
 * user's order unless the agent said the list runs in order.
 */
export function layerTasksCard(card: ITasksCard, layer: ITasksCardLayer): ITasksCard {
	const meta = layer.meta;
	const latest = new Map<string, ITaskDelegation>();
	for (const delegation of layer.delegations ?? []) {
		const known = latest.get(delegation.key);
		if (!known || known.at <= delegation.at) {
			latest.set(delegation.key, delegation);
		}
	}
	let items = card.items.map((item, i): ITasksCardItem => {
		const key = taskMetaKey(item.label);
		const delegation = latest.get(key);
		const independent = meta?.tasks[key]?.independent === true;
		const next: ITasksCardItem = { ...item, index: i + 1, ...(independent ? { independent } : {}) };
		if (!delegation) {
			return next;
		}
		const delegate: ITasksCardDelegate = { taskId: delegation.taskId, kind: delegation.kind, title: delegation.title, state: delegation.state, ...(delegation.result ? { result: delegation.result } : {}) };
		// Done by the other agent: done here too, whatever the agent's list says until it catches up.
		return delegation.state === 'done' && item.state !== 'done'
			? { label: item.label, state: 'done', index: i + 1, delegate }
			: { ...next, delegate };
	});
	const sequential = meta?.order === 'sequential';
	if (!sequential && layer.order?.length) {
		items = applyTaskOrder(items, layer.order);
	}
	const done = items.filter(item => item.state === 'done').length;
	const open = items.filter(item => item.state === 'pending' && item.delegate?.state !== 'running');
	const current = items.find(item => item.state === 'current')?.label ?? open[0]?.label;
	return {
		...card,
		items,
		done,
		current,
		...(meta?.order ? { order: meta.order } : {}),
		reorderable: !sequential && card.live && reorderableLabels(items).length > 1,
	};
}

/** The open tasks the user may move: pending, and not with another agent. */
export function reorderableLabels(items: readonly ITasksCardItem[]): string[] {
	return items.filter(item => item.state === 'pending' && !item.delegate).map(item => item.label);
}

/**
 * The open tasks in the user's order, in the places open tasks had: done and in-progress rows stay
 * where they are. Tasks the order does not name keep their own order after the named ones.
 */
export function applyTaskOrder(items: readonly ITasksCardItem[], order: readonly string[]): ITasksCardItem[] {
	const rank = new Map(order.map((label, i) => [label, i]));
	const movable = (item: ITasksCardItem) => item.state === 'pending' && !item.delegate;
	const sorted = items.filter(movable).map((item, i) => ({ item, i })).sort((a, b) => {
		const ra = rank.get(a.item.label) ?? order.length + a.i;
		const rb = rank.get(b.item.label) ?? order.length + b.i;
		return ra - rb;
	}).map(entry => entry.item);
	let next = 0;
	return items.map(item => movable(item) ? sorted[next++] : item);
}

/** `labels` with `label` moved `delta` places (Alt+Up / Alt+Down), or undefined when it cannot move. */
export function moveTaskLabel(labels: readonly string[], label: string, delta: number): string[] | undefined {
	const from = labels.indexOf(label);
	const to = from + delta;
	if (from < 0 || to < 0 || to >= labels.length || delta === 0) {
		return undefined;
	}
	const next = [...labels];
	next.splice(from, 1);
	next.splice(to, 0, label);
	return next;
}

/** `labels` with `label` dropped before `before` (at the end when undefined), or undefined when nothing moves. */
export function dropTaskLabel(labels: readonly string[], label: string, before: string | undefined): string[] | undefined {
	if (!labels.includes(label) || label === before) {
		return undefined;
	}
	const next = labels.filter(other => other !== label);
	const at = before === undefined ? next.length : next.indexOf(before);
	next.splice(at < 0 ? next.length : at, 0, label);
	return next.every((other, i) => other === labels[i]) ? undefined : next;
}

/** Whether a row offers "Run in subagent" / "Run in new chat": a pending task the agent said stands alone, not handed over yet (or whose agent failed). */
export function canDelegateTask(item: ITasksCardItem): boolean {
	return item.state === 'pending' && item.independent === true && (!item.delegate || item.delegate.state === 'failed');
}

function quote(text: string): string {
	return `"${text.replace(/\s+/g, ' ').trim()}"`;
}

/** What the main agent hears when the user hands one of its tasks to another agent. */
export function delegatedTaskNote(index: number | undefined, label: string, agent: string, kind: 'subagent' | 'chat'): string {
	const which = index ? `task ${index} ${quote(label)}` : `the task ${quote(label)}`;
	const where = kind === 'chat' ? `a new chat ("${agent}")` : `a subagent ("${agent}")`;
	return `[Volt] The user handed ${which} from your task list to ${where}, working in this same checkout. Do not work on it or touch what it changes. Its report comes to you when it finishes: then mark that task completed with TaskUpdate (or tell the user if it failed) and carry on with the rest.`;
}

/** What the main agent hears when the user drags its open tasks into another order. */
export function reorderedTasksNote(labels: readonly string[]): string {
	return `[Volt] The user reordered the remaining tasks: ${labels.map((label, i) => `${i + 1}. ${label.replace(/\s+/g, ' ').trim()}`).join(' ')}. Work in this order.`;
}

/** The brief of the agent a task is handed to: the task, what the others are, and the rules of sharing a checkout. */
export function delegatedTaskBrief(index: number | undefined, label: string, others: readonly Pick<ITasksCardItem, 'label' | 'state'>[]): string {
	const rest = others.filter(other => other.label !== label);
	const text = label.replace(/\s+/g, ' ').trim();
	const lines = [
		index ? `Do task ${index} of the main agent's task list: ${text}` : `Do this task from the main agent's task list: ${text}`,
		'',
		'The user handed this one task to you. You work in the same checkout as the main agent (the same files, the same branch), and it keeps working on its other tasks meanwhile: change only what this task needs, and do not redo, revert or reformat anything else.',
	];
	if (rest.length) {
		lines.push('', 'The other tasks are not yours:', ...rest.map(other => `- [${other.state === 'done' ? 'x' : other.state === 'current' ? '~' : ' '}] ${other.label.replace(/\s+/g, ' ').trim()}`));
	}
	lines.push('', 'End with a short report: what you changed (the files) and how you checked it. The main agent reads it to mark this task done.');
	return lines.join('\n');
}

/** A report's first line, short: the row's "Done by …" tooltip. */
export function reportLine(result: string | undefined): string | undefined {
	const line = result?.split('\n').map(part => part.trim()).find(Boolean);
	return line ? (line.length > 160 ? `${line.slice(0, 159)}${String.fromCharCode(0x2026)}` : line) : undefined;
}
