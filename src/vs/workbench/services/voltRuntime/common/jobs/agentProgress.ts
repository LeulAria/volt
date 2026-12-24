/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';

/**
 * Progress: a short list of stages the agent names for a long piece of work ("Studying the clip",
 * "Build the sound design", "Render the final reel"), shown at the top of the chat's side toolbar
 * with the stage it is on, and a bar when it knows how far along it is. One small tool; the agent
 * calls it when it starts and each time it moves on. Pure rules here; the window's service keeps
 * each chat's progress and the toolbar draws it.
 */
export const PROGRESS_TOOL_NAME = 'progress';

export const PROGRESS_TOOL_NAMES = [PROGRESS_TOOL_NAME] as const;

/** Stages a progress list may have, and how long a label may be. */
export const MAX_PROGRESS_STEPS = 12;
const MAX_LABEL = 80;
const MAX_NOTE = 140;

export const PROGRESS_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: PROGRESS_TOOL_NAME,
		title: 'Updating progress',
		group: 'core',
		description: 'Show the user where a long piece of work stands, at the top of the chat\'s side toolbar. First call: `steps` (3 to 7 short stages) and it starts on the first. Later calls: only `current` (the stage you are on now, 1-based) and optionally `note` or `percent`. `done: true` when all of it is finished. Use it for work with real stages (a video edit, a document, a migration, a deploy), not for quick answers.',
		inputSchema: {
			type: 'object',
			properties: {
				steps: { type: 'array', items: { type: 'string' }, description: 'The stages in order, a few words each, e.g. ["Study the clip", "Design the cards", "Render", "Review the render"]. Give once; giving it again replaces the list.' },
				current: { type: 'integer', description: 'The stage you are on now, counted from 1. Stages before it show as done.' },
				note: { type: 'string', description: 'A few words on what is happening inside the stage, e.g. "frame 240 of 900".' },
				percent: { type: 'number', description: 'How far along the current stage is, 0 to 100, when you know.' },
				title: { type: 'string', description: 'What the whole work is, two to four words, e.g. "Promo reel".' },
				done: { type: 'boolean', description: 'All of it is finished.' },
			},
		},
	},
];

export function isProgressToolName(name: string): boolean {
	return (PROGRESS_TOOL_NAMES as readonly string[]).includes(name);
}

export type AgentProgressStepState = 'done' | 'current' | 'pending';

/** A chat's progress as the toolbar draws it. */
export interface IAgentProgress {
	readonly title: string | undefined;
	readonly steps: readonly string[];
	/** The stage it is on, from 0; `steps.length` once all are done. */
	readonly current: number;
	readonly note: string | undefined;
	/** 0 to 1 within the current stage. */
	readonly percent: number | undefined;
	readonly startedAt: number;
	/** When the stage it is on began. */
	readonly stepAt: number;
	/** How long each stage took, in ms, by its index: set when the agent leaves a stage (added up when it comes back to one). */
	readonly took?: readonly (number | null)[];
	readonly updatedAt: number;
}

function clean(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const text = value.replace(/\s+/g, ' ').trim();
	return text ? (text.length > max ? `${text.slice(0, max - 1)}${String.fromCharCode(0x2026)}` : text) : undefined;
}

function stepLabels(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const labels: string[] = [];
	for (const item of value) {
		// Agents also send { label } or { title } objects, as their to-do tools take.
		const record = item && typeof item === 'object' ? item as Record<string, unknown> : undefined;
		const label = clean(record ? record.label ?? record.title ?? record.name ?? record.content : item, MAX_LABEL);
		if (label) {
			labels.push(label);
		}
	}
	return labels.slice(0, MAX_PROGRESS_STEPS);
}

/**
 * The chat's progress after a call of the tool. A call without `steps` moves the list it has; one
 * with nothing to show is an error the agent can read.
 */
export function applyProgress(previous: IAgentProgress | undefined, args: Record<string, unknown>, now: number): IAgentProgress | { readonly error: string } {
	const given = stepLabels(args.steps);
	if (args.steps !== undefined && args.steps !== null && !given?.length) {
		return { error: '`steps` must be a list of short stage names.' };
	}
	const replaced = !!given && (!previous || given.length !== previous.steps.length || given.some((label, index) => label !== previous.steps[index]));
	const steps = given ?? previous?.steps;
	if (!steps?.length) {
		return { error: 'Give `steps` first: the stages of the work, a few words each.' };
	}
	let current = replaced ? 0 : previous?.current ?? 0;
	if (args.current !== undefined && args.current !== null) {
		const raw = typeof args.current === 'string' ? Number(args.current.trim()) : args.current;
		if (typeof raw === 'number' && Number.isFinite(raw)) {
			current = Math.min(steps.length - 1, Math.max(0, Math.round(raw) - 1));
		} else {
			// The stage by its name, as some agents send it.
			const label = clean(args.current, MAX_LABEL)?.toLowerCase();
			const index = label ? steps.findIndex(step => step.toLowerCase() === label) : -1;
			if (index < 0) {
				return { error: `\`current\` is the number of the stage you are on, 1 to ${steps.length}.` };
			}
			current = index;
		}
	}
	if (args.done === true) {
		current = steps.length;
	}
	const moved = replaced || !previous || current !== previous.current;
	let percent: number | undefined;
	if (typeof args.percent === 'number' && Number.isFinite(args.percent)) {
		// 0 to 100 as asked; a fraction (0.4) is read as one.
		percent = Math.min(1, Math.max(0, args.percent > 1 ? args.percent / 100 : args.percent));
	} else if (!moved) {
		percent = previous?.percent;
	}
	const note = clean(args.note, MAX_NOTE) ?? (moved ? undefined : previous?.note);
	// Leaving a stage keeps the time it took.
	let took = replaced ? undefined : previous?.took;
	if (!replaced && previous && moved && previous.current < steps.length) {
		const next: (number | null)[] = steps.map((_, index) => previous.took?.[index] ?? null);
		next[previous.current] = (next[previous.current] ?? 0) + Math.max(0, now - previous.stepAt);
		took = next;
	}
	return {
		title: clean(args.title, 60) ?? (replaced ? undefined : previous?.title),
		steps,
		current,
		note: current >= steps.length ? undefined : note,
		percent: current >= steps.length ? undefined : percent,
		startedAt: replaced || !previous ? now : previous.startedAt,
		stepAt: moved ? now : previous.stepAt,
		...(took ? { took } : {}),
		updatedAt: now,
	};
}

export function progressStepState(progress: Pick<IAgentProgress, 'current'>, index: number): AgentProgressStepState {
	return index < progress.current ? 'done' : index === progress.current ? 'current' : 'pending';
}

export function isProgressDone(progress: Pick<IAgentProgress, 'current' | 'steps'>): boolean {
	return progress.current >= progress.steps.length;
}

/** 0 to 1 over the whole list: stages done, plus how far the current one is. */
export function progressFraction(progress: Pick<IAgentProgress, 'current' | 'steps' | 'percent'>): number {
	if (!progress.steps.length) {
		return 0;
	}
	return Math.min(1, (Math.min(progress.current, progress.steps.length) + (isProgressDone(progress) ? 0 : progress.percent ?? 0)) / progress.steps.length);
}

/** What the tool answers: short, so calling it costs the agent next to nothing. */
export function progressReply(progress: IAgentProgress): string {
	if (isProgressDone(progress)) {
		return `Shown as done (${progress.steps.length} of ${progress.steps.length}).`;
	}
	return `Shown: stage ${progress.current + 1} of ${progress.steps.length}, "${progress.steps[progress.current]}". It stays there until you move it: send \`done: true\` before your final answer once all of it is finished.`;
}

/**
 * What a new turn's prompt says about a list still open: only the agent can move it, and one that
 * took the chat over (another model, a restart, a condensed history) does not know it is there.
 */
export function openProgressNote(progress: IAgentProgress | undefined): string | undefined {
	if (!progress || isProgressDone(progress)) {
		return undefined;
	}
	const stages = progress.steps.map((step, index) => `${index + 1}. ${step}`).join('; ');
	return `[Volt] The user sees an unfinished Progress list${progress.title ? ` "${progress.title}"` : ''} in this chat: ${stages}. It stands at stage ${progress.current + 1} of ${progress.steps.length}${progress.note ? ` ("${progress.note}")` : ''}. If that is out of date, correct it with ${PROGRESS_TOOL_NAME} (volt MCP server) before you answer: \`done: true\` if all of it is finished, else \`current\` and a fresh \`note\`. Never mark work done that is not; leave the list as it is if it is right. Do not mention this note.`;
}

/** Each chat's unfinished list, in the process that starts its turns (the window, or the agent server). */
const openLists = new Map<string, IAgentProgress>();

/** The method a window tells the agent server a chat's list with, as it starts the turns there. */
export const PROGRESS_SET_METHOD = 'progress.set';

/** Keeps what the chat's next turn is told; a finished or closed list is forgotten. */
export function setOpenProgress(chatId: string, progress: IAgentProgress | undefined): void {
	if (progress && !isProgressDone(progress)) {
		openLists.set(chatId, progress);
	} else {
		openLists.delete(chatId);
	}
}

export function openProgressOf(chatId: string): IAgentProgress | undefined {
	return openLists.get(chatId);
}

/** The open lists as the agent server saves them, so a restart does not lose them. */
export function openProgressEntries(): [string, IAgentProgress][] {
	return [...openLists];
}

/** Reads what {@link openProgressEntries} saved; anything unreadable is skipped. */
export function restoreOpenProgress(saved: unknown): void {
	for (const entry of Array.isArray(saved) ? saved : []) {
		if (Array.isArray(entry) && typeof entry[0] === 'string' && isAgentProgress(entry[1]) && !openLists.has(entry[0])) {
			setOpenProgress(entry[0], entry[1]);
		}
	}
}

export function isAgentProgress(value: unknown): value is IAgentProgress {
	const item = value as Partial<IAgentProgress> | undefined;
	return !!item && Array.isArray(item.steps) && item.steps.every(step => typeof step === 'string') && typeof item.current === 'number'
		&& typeof item.startedAt === 'number' && typeof item.stepAt === 'number' && typeof item.updatedAt === 'number';
}
