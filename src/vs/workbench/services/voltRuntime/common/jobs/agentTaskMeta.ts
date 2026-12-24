/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';

/**
 * What the agent says about its own to-do list that the list itself cannot carry: whether the
 * open tasks may run in any order or must go one after another, and which tasks stand alone (no
 * other task must finish first). ACP `plan` entries carry only text, status and priority, so this
 * small tool works the same for every harness. The composer's Tasks card reads it: a task that
 * stands alone offers "Run in subagent" and "Run in new chat", and a list in any order can be
 * dragged into another order. Pure rules here; the window's service keeps each chat's.
 */
export const TASKS_META_TOOL_NAME = 'tasks_meta';

export const TASKS_META_TOOL_NAMES = [TASKS_META_TOOL_NAME] as const;

/** Tasks one call may describe, and how long a task's text may be. */
export const MAX_TASK_META_ENTRIES = 30;
const MAX_LABEL = 200;

export type AgentTaskOrder = 'free' | 'sequential';

export const TASKS_META_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: TASKS_META_TOOL_NAME,
		title: 'Describing tasks',
		group: 'core',
		description: 'Tell Volt how your to-do list (TaskCreate/TodoWrite) may be worked. Call it after you make a list of 3 or more tasks, and again when the list changes: `order` says whether the open tasks may run in any order ("free") or must go one after another ("sequential"); `tasks` marks each task `independent` (no other task must finish first, and it touches files the others do not) or names what it `depends_on`. The user can then hand an independent task to another agent, or reorder a free list. A task another agent took over is not yours: leave it until its report arrives, then mark it completed.',
		inputSchema: {
			type: 'object',
			properties: {
				order: { type: 'string', enum: ['free', 'sequential'], description: '"free": the open tasks can run in any order. "sequential": each needs the one before it.' },
				tasks: {
					type: 'array',
					description: 'One entry per task, by its exact text in your list.',
					items: {
						type: 'object',
						properties: {
							task: { type: 'string', description: 'The task\'s text exactly as in your list (its subject).' },
							independent: { type: 'boolean', description: 'True when no other task must finish first and another agent could do it alone in the same checkout.' },
							depends_on: { type: 'array', items: { type: 'string' }, description: 'The texts of the tasks that must finish first.' },
						},
						required: ['task'],
					},
				},
			},
		},
	},
];

export function isTasksMetaToolName(name: string): boolean {
	return (TASKS_META_TOOL_NAMES as readonly string[]).includes(name);
}

export interface IAgentTaskMetaEntry {
	readonly independent?: boolean;
	readonly dependsOn?: readonly string[];
}

/** A chat's list as the agent described it. Tasks are keyed by {@link taskMetaKey}. */
export interface IAgentTaskMeta {
	readonly order?: AgentTaskOrder;
	readonly tasks: Readonly<Record<string, IAgentTaskMetaEntry>>;
	readonly updatedAt: number;
}

/** A task's text as a key: case, spacing and a trailing full stop do not matter. */
export function taskMetaKey(label: string): string {
	return label.replace(/\s+/g, ' ').trim().replace(/\.$/, '').toLowerCase();
}

function label(value: unknown): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const text = value.replace(/\s+/g, ' ').trim();
	return text ? text.slice(0, MAX_LABEL) : undefined;
}

/** The next description from a `tasks_meta` call: entries merge into what the chat had, by task. */
export function applyTaskMeta(previous: IAgentTaskMeta | undefined, args: Record<string, unknown>, now: number): IAgentTaskMeta | { readonly error: string } {
	const order = args.order === 'free' || args.order === 'sequential' ? args.order : undefined;
	if (args.order !== undefined && !order) {
		return { error: '`order` is "free" or "sequential".' };
	}
	if (args.tasks !== undefined && !Array.isArray(args.tasks)) {
		return { error: '`tasks` takes objects: { task, independent?, depends_on? }.' };
	}
	const entries = (args.tasks as unknown[] | undefined) ?? [];
	if (!order && !entries.length) {
		return { error: 'Give `order`, `tasks`, or both.' };
	}
	const tasks: Record<string, IAgentTaskMetaEntry> = { ...previous?.tasks };
	for (const raw of entries.slice(0, MAX_TASK_META_ENTRIES)) {
		const entry = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
		const text = label(entry.task);
		if (!text) {
			return { error: 'Each entry in `tasks` needs `task`: the task\'s text as in your list.' };
		}
		const dependsOn = Array.isArray(entry.depends_on) ? entry.depends_on.map(label).filter((item): item is string => !!item) : undefined;
		const independent = typeof entry.independent === 'boolean' ? entry.independent : dependsOn ? dependsOn.length === 0 : undefined;
		tasks[taskMetaKey(text)] = {
			...(independent !== undefined ? { independent } : {}),
			...(dependsOn?.length ? { dependsOn } : {}),
		};
	}
	const kept = order ?? previous?.order;
	return { ...(kept ? { order: kept } : {}), tasks, updatedAt: now };
}

/** What the agent hears back. */
export function tasksMetaReply(meta: IAgentTaskMeta): string {
	const all = Object.values(meta.tasks);
	const independent = all.filter(entry => entry.independent).length;
	const order = meta.order === 'sequential' ? 'The list runs in order.' : meta.order === 'free' ? 'The user may reorder the open tasks.' : '';
	return `Noted. ${independent} of ${all.length} described tasks are independent. ${order}`.trim();
}

export function isAgentTaskMeta(value: unknown): value is IAgentTaskMeta {
	const meta = value as IAgentTaskMeta | undefined;
	return !!meta && typeof meta === 'object' && typeof meta.updatedAt === 'number' && !!meta.tasks && typeof meta.tasks === 'object'
		&& (meta.order === undefined || meta.order === 'free' || meta.order === 'sequential');
}
