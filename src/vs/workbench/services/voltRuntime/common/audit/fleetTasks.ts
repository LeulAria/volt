/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The Fleet page's "Subagents" and "Queue" groups: every subagent any chat started, and every
 * message waiting in any chat's queue, so the user runs all of them from one place (stop a
 * subagent, send a queued message now, drop it). Also the filter the page's search box applies
 * to every group.
 *
 * This module is pure: the orchestrator's state in, rows out.
 */

import { harnessSubagentChatId } from '../orchestration/harnessSubagents.js';
import { IOrchQueueItem, IOrchState, IOrchTask, OrchTaskState } from '../orchestration/orchestrator.js';
import { agentRow, IOrchAgentRow } from '../orchestration/orchestratorViews.js';

export interface IFleetTaskRow extends IOrchAgentRow {
	/** The chat that opens when the row is clicked: the subagent's own, else its parent's. */
	readonly chatId: string;
	readonly team?: string;
	/** Spent so far, in USD, when known. */
	readonly usd?: number;
}

/** A subagent that ended stays listed this long. */
export const FLEET_TASK_RECENT_MS = 30 * 60_000;
export const FLEET_TASK_LIMIT = 40;

function isLive(state: OrchTaskState): boolean {
	return state === 'queued' || state === 'running' || state === 'waiting';
}

function rank(task: IOrchTask): number {
	return task.state === 'waiting' ? 0 : task.state === 'running' ? 1 : task.state === 'queued' ? 2 : 3;
}

/**
 * Live subagents first (waiting on the user, then running, then queued), then the ones that ended
 * lately; the newest first within each. Only subagents of chats the page lists (`chats`), when given.
 */
export function buildFleetTasks(state: Pick<IOrchState, 'tasks'>, now: number, options: { readonly chats?: ReadonlySet<string>; readonly recentMs?: number; readonly limit?: number } = {}): IFleetTaskRow[] {
	const recentMs = options.recentMs ?? FLEET_TASK_RECENT_MS;
	return Object.values(state.tasks)
		.filter(task => (!options.chats || options.chats.has(task.rootId) || options.chats.has(task.parentId))
			&& (isLive(task.state) || now - (task.endedAt ?? task.createdAt) < recentMs))
		.sort((a, b) => rank(a) - rank(b) || (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.slice(0, options.limit ?? FLEET_TASK_LIMIT)
		.map((task): IFleetTaskRow => ({
			...agentRow(task),
			chatId: task.childId ?? (task.source === 'harness' ? harnessSubagentChatId(task.id) : task.parentId),
			...(task.team ? { team: task.team } : {}),
			...(task.usage?.costUsd !== undefined ? { usd: task.usage.costUsd } : {}),
		}));
}

export interface IFleetQueueRow {
	/** `<chat>/<item>`: unique on the page. */
	readonly id: string;
	readonly chatId: string;
	readonly itemId: string;
	/** The message, in one line. */
	readonly text: string;
	readonly at: number;
	/** Its place in its chat's queue, from 1. */
	readonly position: number;
	/** Messages in that queue. */
	readonly of: number;
	/** Open in the composer for editing: the queue waits at it. */
	readonly held: boolean;
	/** The chat runs a turn now: the message waits for it. */
	readonly behindTurn: boolean;
	/** Why the queue does not move on its own, when it is paused. */
	readonly paused?: string;
}

function promptLine(item: IOrchQueueItem): string {
	const display = item.prompt.display as { readonly text?: unknown } | undefined;
	const text = typeof display?.text === 'string' && display.text.trim() ? display.text : item.prompt.text;
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > 240 ? `${line.slice(0, 239).trimEnd()}\u2026` : line;
}

/**
 * Every message the user queued in a chat, in each chat's order; chats whose queue is at its head
 * now (nothing running, not paused) first, then the oldest message first. Only the user's own
 * prompts: a subagent's brief and Volt's notifications are not the user's to manage here.
 */
export function buildFleetQueue(state: Pick<IOrchState, 'threads'>, options: { readonly chats?: ReadonlySet<string> } = {}): IFleetQueueRow[] {
	const rows: IFleetQueueRow[] = [];
	for (const [chatId, thread] of Object.entries(state.threads)) {
		if (options.chats && !options.chats.has(chatId)) {
			continue;
		}
		const items = thread.queue.filter(item => (item.kind ?? 'prompt') === 'prompt' || item.kind === 'followup');
		items.forEach((item, index) => rows.push({
			id: `${chatId}/${item.id}`,
			chatId,
			itemId: item.id,
			text: promptLine(item),
			at: item.at,
			position: index + 1,
			of: items.length,
			held: !!item.held,
			behindTurn: !!thread.active,
			...(thread.pause ? { paused: thread.pause } : {}),
		}));
	}
	// A chat's place: its first message's time.
	const first = new Map<string, number>();
	for (const row of rows) {
		first.set(row.chatId, Math.min(first.get(row.chatId) ?? Infinity, row.at));
	}
	return rows.sort((a, b) => a.chatId === b.chatId
		? a.position - b.position
		: (first.get(a.chatId)! - first.get(b.chatId)!) || (a.chatId < b.chatId ? -1 : 1));
}

/** Whether every word of the filter is in one of the texts (case and accents ignored). */
export function fleetMatches(query: string, ...texts: readonly (string | undefined)[]): boolean {
	const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (!words.length) {
		return true;
	}
	const haystack = fold(texts.filter(Boolean).join('\n'));
	return words.every(word => haystack.includes(word));
}
