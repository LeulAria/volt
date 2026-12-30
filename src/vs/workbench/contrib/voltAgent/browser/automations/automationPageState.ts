/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { formatTimeOfDay, IAutomationDraft, IAutomationRepository, IAutomationTool, nameFromInstructions } from '../../../../services/voltRuntime/common/automations/automations.js';
import type { AutomationsView } from './automationRoutes.js';

/**
 * What the Automations page and the sidebar's Automations list show. Pure, so the two always agree
 * and the changes between states can be tested.
 *
 * - `loading`: the stored automations are not read yet. Nothing is said about them: "none yet"
 *   here would flash at everyone who has some.
 * - `first`: there are none. The page asks for the first one.
 * - `noMatch`: there are some, and the search hides them all.
 * - `list`: at least one shows.
 */
export type AutomationsPageState = 'loading' | 'first' | 'noMatch' | 'list';

export interface IAutomationsPageInput {
	/** `IAutomationService.whenReady` has resolved. */
	readonly ready: boolean;
	/** Every automation there is. */
	readonly total: number;
	/** The ones the search leaves. */
	readonly matches: number;
}

export function automationsPageState(input: IAutomationsPageInput): AutomationsPageState {
	if (!input.ready) {
		return 'loading';
	}
	if (!input.total) {
		// Also with text in the search box: there is nothing to clear it for.
		return 'first';
	}
	return input.matches ? 'list' : 'noMatch';
}

/** The parts of the Automations page that come and go. Its title, Workflows and the templates always show. */
export interface IAutomationsPageParts {
	/** List, Day, Week and Month. */
	readonly viewTabs: boolean;
	/** The search box and All Runs. */
	readonly search: boolean;
	readonly summary: boolean;
	/** The form that asks for the first automation. */
	readonly firstRun: boolean;
	readonly newButton: boolean;
	/** Volt's own agents. */
	readonly builtIns: boolean;
	readonly table: boolean;
	readonly calendar: boolean;
	readonly noMatch: boolean;
}

export function automationsPageParts(state: AutomationsPageState, view: AutomationsView): IAutomationsPageParts {
	const some = state === 'list' || state === 'noMatch';
	const firstRun = state === 'first' && view === 'list';
	return {
		viewTabs: state !== 'loading',
		search: some,
		summary: some,
		firstRun,
		// The form is the New Automation button.
		newButton: !firstRun,
		// With none yet they are among the templates right below.
		builtIns: some,
		table: state === 'list' && view === 'list',
		// Also empty: a click on it schedules the first automation.
		calendar: (state === 'list' || state === 'first') && view !== 'list',
		noMatch: state === 'noMatch',
	};
}

/**
 * The selected automation after the list changed. A selection holds while its automation exists.
 * The first automation ever saved is selected, so it is plain where the sentence went; ones added
 * later (an agent made one, another window) leave the selection alone.
 *
 * @param before The ids listed before, undefined when nothing was read yet.
 */
export function automationSelectionAfter(before: readonly string[] | undefined, after: readonly string[], selected: string | undefined): string | undefined {
	if (selected !== undefined && after.includes(selected)) {
		return selected;
	}
	return before && !before.length ? after[0] : undefined;
}

export interface IFirstAutomationInput {
	/** What the agent should do, as typed. */
	readonly sentence: string;
	/** When, every day: minutes after midnight. */
	readonly minutes: number;
	readonly repository?: IAutomationRepository;
	readonly modelRef?: string;
	readonly mode?: string;
	readonly workflowId?: string;
	/** Tools named in the sentence, beside Memories, which every automation starts with. */
	readonly tools?: readonly Pick<IAutomationTool, 'kind' | 'server'>[];
	readonly newId: (prefix: string) => string;
}

/**
 * The automation the first-run form makes: the sentence, every day at the picked time, switched on.
 * Undefined without a sentence.
 */
export function firstAutomationDraft(input: IFirstAutomationInput): IAutomationDraft | undefined {
	const instructions = input.sentence.trim();
	if (!instructions) {
		return undefined;
	}
	return {
		name: nameFromInstructions(instructions),
		instructions,
		// A time was picked: it should run then, without a second switch to find.
		enabled: true,
		triggers: [{ id: input.newId('tr'), provider: 'schedule', event: 'daily', schedule: { type: 'daily', time: formatTimeOfDay(input.minutes) } }],
		repositories: input.repository ? [input.repository] : [],
		tools: [{ kind: 'memories' as const }, ...(input.tools ?? []).filter(tool => tool.kind !== 'memories')].map(tool => ({ id: input.newId('t'), ...tool })),
		...(input.modelRef ? { modelRef: input.modelRef } : {}),
		...(input.mode ? { mode: input.mode } : {}),
		...(input.workflowId ? { workflowId: input.workflowId } : {}),
	};
}
