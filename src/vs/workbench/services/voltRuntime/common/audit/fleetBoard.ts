/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The Fleet page's "Agents" list: one row per chat that is working, waiting, queued or was active
 * lately, with its checkout and branch, and where two chats step on each other.
 *
 * This module is pure: plain inputs in, rows out. The window service (agentFleetBoardService.ts)
 * gathers the inputs. `findOverlaps` in orchestration/agentFleet.ts tells agents the same thing in
 * prose; here it comes back as data so the page can mark rows.
 */

/** A chat's state, as `threadStatus` names it (orchestratorViews.ts). */
export type FleetBoardState = 'idle' | 'starting' | 'working' | 'stopping' | 'needsInput' | 'delegating' | 'queued' | 'paused' | 'blocked' | 'moving' | 'limited' | 'failed' | 'interrupted';

export interface IFleetBoardChat {
	readonly id: string;
	readonly title: string;
	readonly state: FleetBoardState;
	readonly project: string;
	/** The repository it belongs to (the project's id): overlaps are looked for within one. */
	readonly repo: string;
	/** The folder it works in: its worktree, else the project's folder. */
	readonly checkout?: string;
	/** Its worktree's branch, when it has one. */
	readonly branch?: string;
	/** The last thing the user asked it. */
	readonly task?: string;
	/** When it was last active. */
	readonly at: number;
	readonly archived?: boolean;
	readonly subagent?: boolean;
	/** When its running turn began. */
	readonly since?: number;
	/** Messages waiting in its queue. */
	readonly queued?: number;
	/** Subagents it has running or waiting to run. */
	readonly subagents?: number;
	readonly model?: string;
}

export interface IFleetBoardRow {
	readonly id: string;
	readonly title: string;
	readonly state: FleetBoardState;
	readonly project: string;
	readonly repo: string;
	readonly checkout?: string;
	readonly branch?: string;
	/** One line. */
	readonly task: string;
	readonly at: number;
	/** Uncommitted changed files in its checkout; undefined when not read. */
	readonly changed?: number;
	/** When its running turn began. */
	readonly since?: number;
	readonly queued?: number;
	readonly subagents?: number;
	readonly model?: string;
}

export interface IFleetBoardOptions {
	readonly now: number;
	/** How long an idle chat stays listed after its last activity. */
	readonly recentMs?: number;
	readonly limit?: number;
	/** Changed files per checkout path (as `checkoutKey` names it). */
	readonly changed?: ReadonlyMap<string, number>;
}

export const FLEET_BOARD_RECENT_MS = 24 * 3_600_000;
export const FLEET_BOARD_LIMIT = 40;

/** A turn runs or is about to. */
export function isWorkingFleetState(state: FleetBoardState): boolean {
	return state === 'working' || state === 'starting' || state === 'stopping' || state === 'delegating' || state === 'moving';
}

/** Something is going on or waiting: the chat is listed however long ago it was active. */
export function isLiveFleetState(state: FleetBoardState): boolean {
	return state !== 'idle' && state !== 'failed' && state !== 'interrupted';
}

/** Two chats in these states in one checkout write the same files with nothing between them. */
export function isWritingFleetState(state: FleetBoardState): boolean {
	return state === 'working' || state === 'starting' || state === 'stopping' || state === 'queued' || state === 'blocked' || state === 'moving';
}

/** One name per folder: macOS /private aliases and trailing slashes do not make two checkouts. */
export function checkoutKey(path: string): string {
	return path.replace(/^\/private\/(tmp|var)\//, '/$1/').replace(/[\\/]+$/, '');
}

function taskLine(text: string | undefined): string {
	const line = (text ?? '').replace(/\s+/g, ' ').trim();
	return line.length > 200 ? `${line.slice(0, 199).trimEnd()}\u2026` : line;
}

function rank(state: FleetBoardState): number {
	return isWorkingFleetState(state) ? 0 : isLiveFleetState(state) ? 1 : 2;
}

/**
 * The rows to show: chats that are live, and idle ones active within `recentMs`; never subagents
 * or archived chats. Working chats first, then waiting and queued ones, then the rest; the most
 * recently active first within each.
 */
export function buildFleetRows(chats: readonly IFleetBoardChat[], options: IFleetBoardOptions): IFleetBoardRow[] {
	const recentMs = options.recentMs ?? FLEET_BOARD_RECENT_MS;
	return chats
		.filter(chat => !chat.archived && !chat.subagent && (isLiveFleetState(chat.state) || options.now - chat.at < recentMs))
		.sort((a, b) => rank(a.state) - rank(b.state) || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.slice(0, options.limit ?? FLEET_BOARD_LIMIT)
		.map(chat => {
			const changed = chat.checkout ? options.changed?.get(checkoutKey(chat.checkout)) : undefined;
			return {
				id: chat.id,
				title: chat.title,
				state: chat.state,
				project: chat.project,
				repo: chat.repo,
				...(chat.checkout ? { checkout: chat.checkout } : {}),
				...(chat.branch ? { branch: chat.branch } : {}),
				task: taskLine(chat.task),
				at: chat.at,
				...(changed !== undefined ? { changed } : {}),
				...(chat.since !== undefined ? { since: chat.since } : {}),
				...(chat.queued ? { queued: chat.queued } : {}),
				...(chat.subagents ? { subagents: chat.subagents } : {}),
				...(chat.model ? { model: chat.model } : {}),
			};
		});
}

/** The checkouts the rows work in, in row order, each once: the ones worth a `git status`. */
export function fleetCheckouts(rows: readonly IFleetBoardRow[], max: number): string[] {
	const paths: string[] = [];
	for (const row of rows) {
		const key = row.checkout ? checkoutKey(row.checkout) : undefined;
		if (key && !paths.includes(key)) {
			paths.push(key);
		}
	}
	return paths.slice(0, max);
}

//#region Overlaps

export interface IFleetOverlapChat {
	readonly id: string;
	readonly title: string;
}

/** Several chats running turns in one checkout: their edits land in the same files now. */
export interface IFleetSameCheckoutOverlap {
	readonly kind: 'sameCheckout';
	readonly repo: string;
	readonly path: string;
	readonly chats: readonly IFleetOverlapChat[];
}

/** The same files changed in two checkouts of one repository: a merge conflict later. */
export interface IFleetSameFileOverlap {
	readonly kind: 'sameFile';
	readonly repo: string;
	readonly paths: readonly [string, string];
	/** The chats of the first checkout, then of the second. */
	readonly sides: readonly [readonly IFleetOverlapChat[], readonly IFleetOverlapChat[]];
	/** The first files both changed (at most `maxFiles`). */
	readonly files: readonly string[];
	/** How many more both changed. */
	readonly more: number;
}

export type IFleetOverlap = IFleetSameCheckoutOverlap | IFleetSameFileOverlap;

/**
 * Where the rows step on each other. `files` gives each checkout's changed files (relative paths,
 * keyed as `checkoutKey` names the checkout); a checkout that was not read has none and so only
 * shows up for chats working in it at once.
 */
export function findFleetOverlaps(rows: readonly IFleetBoardRow[], files: ReadonlyMap<string, readonly string[]>, maxFiles = 6): IFleetOverlap[] {
	interface ICheckout { readonly repo: string; readonly path: string; readonly rows: IFleetBoardRow[] }
	const checkouts = new Map<string, ICheckout>();
	for (const row of rows) {
		if (!row.checkout) {
			continue;
		}
		const path = checkoutKey(row.checkout);
		const key = `${row.repo}\n${path}`;
		const checkout = checkouts.get(key) ?? { repo: row.repo, path, rows: [] };
		checkout.rows.push(row);
		checkouts.set(key, checkout);
	}
	const chat = (row: IFleetBoardRow): IFleetOverlapChat => ({ id: row.id, title: row.title });
	const overlaps: IFleetOverlap[] = [];
	const list = [...checkouts.values()];
	for (const checkout of list) {
		const writing = checkout.rows.filter(row => isWritingFleetState(row.state));
		if (writing.length > 1) {
			overlaps.push({ kind: 'sameCheckout', repo: checkout.repo, path: checkout.path, chats: writing.map(chat) });
		}
	}
	for (let i = 0; i < list.length; i++) {
		for (let j = i + 1; j < list.length; j++) {
			if (list[i].repo !== list[j].repo) {
				continue;
			}
			const theirs = new Set(files.get(list[j].path) ?? []);
			const both = (files.get(list[i].path) ?? []).filter(file => theirs.has(file));
			if (both.length) {
				overlaps.push({
					kind: 'sameFile',
					repo: list[i].repo,
					paths: [list[i].path, list[j].path],
					sides: [list[i].rows.map(chat), list[j].rows.map(chat)],
					files: both.slice(0, maxFiles),
					more: Math.max(0, both.length - maxFiles),
				});
			}
		}
	}
	return overlaps;
}

/** The chats an overlap involves. */
export function overlapChats(overlap: IFleetOverlap): readonly IFleetOverlapChat[] {
	return overlap.kind === 'sameCheckout' ? overlap.chats : [...overlap.sides[0], ...overlap.sides[1]];
}

/** Each involved chat with the overlaps it is part of. */
export function overlapsByChat(overlaps: readonly IFleetOverlap[]): Map<string, IFleetOverlap[]> {
	const byChat = new Map<string, IFleetOverlap[]>();
	for (const overlap of overlaps) {
		for (const chat of overlapChats(overlap)) {
			byChat.set(chat.id, [...(byChat.get(chat.id) ?? []), overlap]);
		}
	}
	return byChat;
}

//#endregion
