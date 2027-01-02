/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the Context Usage and Session Usage cards show on a phone, as a detail view in a bottom
// sheet (voltDetailSheet.ts): one big figure, the line under it, a thin bar of what makes it up,
// then label and value rows. The functions here only work the figures out; agentContextUsageView.ts
// adds the action tiles and opens the sheet.

import { $, append } from '../../../../../base/browser/dom.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { setVoltSegment, VOLT_SEGMENT_LIST_CLASS } from '../../../../../base/browser/ui/voltMobile/voltSegment.js';
import { segmentPosition, segmentRowHeight } from '../../../../../base/browser/ui/voltMobile/voltSegmentModel.js';
import { isVoltCompact } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { IVoltDetailModel, IVoltDetailRow, IVoltDetailSection, IVoltDetailSegment } from '../chrome/voltDetailSheet.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import { formatContextPercent, formatContextTokens, IContextUsageSnapshot } from './agentContextUsage.js';
import { ISessionUsageSummary, SESSION_SPEND_KINDS, SessionSpendKind } from './agentSessionUsage.js';

/** Everything of a detail view but its tiles. */
export type UsageSheetFacts = Omit<IVoltDetailModel, 'tiles'>;

export type UsageSheetMetric = 'cost' | 'tokens';

/** The meter turns to its warning colour from here, and to its error colour from {@link CONTEXT_CRITICAL_PERCENT}. */
const CONTEXT_WARN_PERCENT = 80;
const CONTEXT_CRITICAL_PERCENT = 95;

/** The sheet lists this many of the latest turns; the chart of every turn is a page further (Details). */
export const SESSION_SHEET_TURNS_MAX = 20;

/**
 * Context Usage as a detail view: how full the window is, the tokens behind that share, a bar of
 * what fills it with the unused part at its end, then the model and window, and a row per part.
 */
export function contextSheetFacts(snapshot: IContextUsageSnapshot): UsageSheetFacts {
	const used = formatContextTokens(snapshot.used);
	const limit = formatContextTokens(snapshot.limit);
	const segments: IVoltDetailSegment[] = snapshot.items
		.filter(item => item.tokens > 0)
		.map(item => ({ label: `${item.label} ${formatContextTokens(item.tokens)}`, weight: item.tokens, color: item.color }));
	const window: IVoltDetailRow[] = [];
	if (snapshot.modelName) {
		window.push({ label: localize('voltAgent.contextSheet.model', "Model"), value: snapshot.modelName });
	}
	window.push(
		{ label: localize('voltAgent.contextSheet.window', "Window"), value: localize('voltAgent.contextSheet.tokens', "{0} tokens", limit) },
		{ label: localize('voltAgent.contextSheet.used', "Used"), value: snapshot.estimated ? `~${used}` : used },
		{ label: localize('voltAgent.contextSheet.free', "Free"), value: formatContextTokens(Math.max(0, snapshot.limit - snapshot.used)) },
	);
	const parts: IVoltDetailRow[] = snapshot.items.map(item => ({ label: item.label, value: formatContextTokens(item.tokens), swatch: item.color }));
	const sections: IVoltDetailSection[] = [{ rows: window }, { title: localize('voltAgent.contextSheet.parts', "In the window"), rows: parts }];
	const notes: string[] = [];
	if (snapshot.estimated) {
		notes.push(localize('voltAgent.contextSheet.estimated', "Estimated from the conversation: the agent has not reported its own count yet."));
	}
	// No note for `snapshot.compacted`: it only says the conversation does not fit beside Volt's own
	// estimate of the prompt and tools, which a one-turn chat also hits. It shapes the bar, not a claim.
	return {
		hero: formatContextPercent(snapshot.percent),
		caption: localize('voltAgent.contextSheet.caption', "{0} of {1} tokens", used, limit),
		...(snapshot.percent >= CONTEXT_CRITICAL_PERCENT ? { tone: 'critical' as const } : snapshot.percent >= CONTEXT_WARN_PERCENT ? { tone: 'warn' as const } : {}),
		segments,
		segmentsRest: Math.max(0, snapshot.limit - snapshot.used),
		sections,
		...(notes.length ? { footnote: notes.join(' ') } : {}),
	};
}

const KIND_LABELS: Record<SessionSpendKind, () => string> = {
	input: () => localize('voltAgent.sessionUsage.input', "Input"),
	cacheRead: () => localize('voltAgent.sessionUsage.cacheRead', "Cache read"),
	cacheWrite: () => localize('voltAgent.sessionUsage.cacheWrite', "Cache write"),
	output: () => localize('voltAgent.sessionUsage.output', "Output"),
};

/** The classes the Session Usage card paints its token kinds with (agentEditor.css, under `.volt-session-usage`). */
const KIND_CLASSES: Record<SessionSpendKind, string> = {
	input: 'kind-input',
	cacheRead: 'kind-cache-read',
	cacheWrite: 'kind-cache-write',
	output: 'kind-output',
};

/** Whether any of the session's turns has a price. */
export function sessionIsPriced(summary: ISessionUsageSummary): boolean {
	return summary.turns.length > summary.unpricedTurns;
}

/** The figure the sheet leads with: the one asked for, but dollars only when a turn has a price. */
export function sessionSheetMetric(summary: ISessionUsageSummary, wanted: UsageSheetMetric | undefined): UsageSheetMetric {
	return sessionIsPriced(summary) && wanted !== 'tokens' ? 'cost' : 'tokens';
}

function turnsLabel(count: number): string {
	return count === 1 ? localize('voltAgent.sessionUsage.modelOneTurn', "1 turn") : localize('voltAgent.sessionUsage.modelTurns', "{0} turns", count);
}

/** The session's tokens, or a dash while the only turn is still running (Claude counts when it ends). */
function sessionTokens(summary: ISessionUsageSummary): string {
	return summary.total > 0 || !summary.uncountedTurns ? formatContextTokens(summary.total) : '\u2014';
}

/**
 * Session Usage as a detail view: the cost (or the tokens) as the figure with the other under it,
 * a bar by token kind, then the budget, a row per token kind and a row per model.
 */
export function sessionSheetFacts(summary: ISessionUsageSummary, wanted: UsageSheetMetric | undefined, budget?: { readonly budgetUsd: number; readonly spentUsd: number | undefined }): UsageSheetFacts {
	const metric = sessionSheetMetric(summary, wanted);
	const priced = sessionIsPriced(summary);
	const tokens = sessionTokens(summary);
	const turns = turnsLabel(summary.turns.length);
	const other = metric === 'cost'
		? localize('voltAgent.contextSheet.tokens', "{0} tokens", tokens)
		: priced ? formatCost(summary.costUsd) : undefined;
	const caption = [other, turns, summary.running ? localize('voltAgent.sessionSheet.soFar', "so far") : undefined].filter(Boolean).join(' \u00b7 ');

	const parts = metric === 'cost' ? summary.costByKind : summary.tokens;
	const segments: IVoltDetailSegment[] = SESSION_SPEND_KINDS
		.filter(kind => parts[kind] > 0)
		.map(kind => ({ label: KIND_LABELS[kind](), weight: parts[kind], className: KIND_CLASSES[kind] }));

	const sections: IVoltDetailSection[] = [];
	if (budget && budget.budgetUsd > 0) {
		sections.push({
			rows: [{
				label: localize('voltAgent.sessionSheet.budget', "Budget"),
				value: budget.spentUsd === undefined
					? formatCost(budget.budgetUsd)
					: localize('voltAgent.sessionSheet.budgetOf', "{0} of {1}", formatCost(budget.spentUsd), formatCost(budget.budgetUsd)),
			}],
		});
	}
	const uncounted = summary.total <= 0 && summary.uncountedTurns > 0;
	sections.push({
		title: localize('voltAgent.sessionUsage.breakdown', "By token type"),
		rows: SESSION_SPEND_KINDS.map(kind => {
			const count = uncounted ? '\u2014' : formatContextTokens(summary.tokens[kind]);
			const cost = summary.costByKind[kind] > 0 ? formatCost(summary.costByKind[kind]) : undefined;
			return { label: KIND_LABELS[kind](), value: cost ? `${count} \u00b7 ${cost}` : count, swatchClass: KIND_CLASSES[kind] };
		}),
	});
	if (summary.models.length) {
		sections.push({
			title: localize('voltAgent.sessionUsage.models', "Models"),
			rows: summary.models.map(model => {
				const bits = [turnsLabel(model.turns), model.total > 0 ? formatContextTokens(model.total) : undefined, model.unpricedTurns === model.turns ? undefined : formatCost(model.costUsd)];
				return { label: model.label, value: bits.filter(Boolean).join(' \u00b7 ') };
			}),
		});
	}

	const notes: string[] = [];
	if (priced && summary.reportedTurns === 0) {
		notes.push(localize('voltAgent.sessionUsage.listPrices', "At public API list prices; subscriptions bill differently."));
	} else if (summary.reportedTurns > 0 && summary.reportedTurns < summary.turns.length) {
		notes.push(localize('voltAgent.sessionUsage.mixed', "Agent-reported cost where given, list prices otherwise."));
	}
	if (summary.unpricedTurns > 0) {
		notes.push(summary.unpricedTurns === 1
			? localize('voltAgent.sessionUsage.unpricedOne', "1 turn has no known price.")
			: localize('voltAgent.sessionUsage.unpriced', "{0} turns have no known price.", summary.unpricedTurns));
	}
	return {
		hero: metric === 'cost' ? formatCost(summary.costUsd) : tokens,
		caption,
		segments,
		sections,
		...(notes.length ? { footnote: notes.join(' ') } : {}),
	};
}

/** A turn of the session as a row of the sheet's list. */
export interface ISessionSheetTurn {
	/** 1-based, as the card's chart numbers them. */
	readonly index: number;
	readonly turnId: string | undefined;
	/** The prompt's first line. */
	readonly title: string;
	/** The model that answered. */
	readonly meta: string;
	/** The turn's cost or tokens, by the sheet's metric; a dash when it has none. */
	readonly value: string;
}

/** The latest turns first, at most `max` of them. */
export function sessionSheetTurns(summary: ISessionUsageSummary, wanted: UsageSheetMetric | undefined, max = SESSION_SHEET_TURNS_MAX): ISessionSheetTurn[] {
	const metric = sessionSheetMetric(summary, wanted);
	return summary.turns.slice(-Math.max(0, max)).reverse().map(turn => ({
		index: turn.index,
		turnId: turn.turnId,
		title: turn.prompt || localize('voltAgent.sessionUsage.turn', "Turn {0}", turn.index),
		meta: turn.running ? localize('voltAgent.sessionSheet.turnRunning', "{0} \u00b7 running", turn.modelLabel) : turn.modelLabel,
		value: metric === 'cost'
			? turn.costUsd !== undefined ? formatCost(turn.costUsd) : '\u2014'
			: turn.uncounted ? '\u2014' : formatContextTokens(turn.total),
	}));
}

/** The session's figures as plain text, for the clipboard. */
export function sessionSheetSummaryText(summary: ISessionUsageSummary): string {
	const lines = [
		sessionIsPriced(summary)
			? localize('voltAgent.sessionSheet.copyTotal', "Session usage: {0} tokens, {1}, {2}", sessionTokens(summary), formatCost(summary.costUsd), turnsLabel(summary.turns.length))
			: localize('voltAgent.sessionSheet.copyTotalTokens', "Session usage: {0} tokens, {1}", sessionTokens(summary), turnsLabel(summary.turns.length)),
		...SESSION_SPEND_KINDS.map(kind => `${KIND_LABELS[kind]()}: ${formatContextTokens(summary.tokens[kind])}`),
		...summary.models.map(model => `${model.label}: ${[turnsLabel(model.turns), formatContextTokens(model.total), model.unpricedTurns === model.turns ? undefined : formatCost(model.costUsd)].filter(Boolean).join(', ')}`),
	];
	return lines.join('\n');
}

// ---- The turns, as a list ------------------------------------------------------------------

/** Two lines under a finger. */
const TURN_ROW_HEIGHT = 52;

interface ITurnTemplate {
	readonly row: HTMLElement;
	readonly lead: HTMLElement;
	readonly title: HTMLElement;
	readonly meta: HTMLElement;
	readonly value: HTMLElement;
}

/**
 * On a phone the turns are the segments of one group (voltMobile.css, "Segmented lists"): the row's
 * own height is its surface, and the gap under it is added.
 */
function turnRowHeight(): number {
	return isVoltCompact() ? segmentRowHeight(TURN_ROW_HEIGHT) : TURN_ROW_HEIGHT;
}

class TurnDelegate implements IListVirtualDelegate<ISessionSheetTurn> {
	getHeight(): number {
		return turnRowHeight();
	}
	getTemplateId(): string {
		return TurnRenderer.TEMPLATE_ID;
	}
}

class TurnRenderer implements IListRenderer<ISessionSheetTurn, ITurnTemplate> {
	static readonly TEMPLATE_ID = 'voltSessionSheetTurn';
	readonly templateId = TurnRenderer.TEMPLATE_ID;

	/** `count`: how many turns are listed; on a phone they are one group of segments. */
	constructor(private readonly count: number) { }

	renderTemplate(container: HTMLElement): ITurnTemplate {
		// The list's own row element keeps its class: ours goes inside it.
		const row = append(container, $('.volt-detail-list-row'));
		const lead = append(row, $('span.lead'));
		const text = append(row, $('span.text'));
		return { row, lead, title: append(text, $('span.title')), meta: append(text, $('span.meta')), value: append(row, $('span.value')) };
	}

	renderElement(turn: ISessionSheetTurn, index: number, template: ITurnTemplate): void {
		setVoltSegment(template.row, isVoltCompact() ? segmentPosition(index, this.count) : undefined);
		template.lead.textContent = String(turn.index);
		template.title.textContent = turn.title;
		template.meta.textContent = turn.meta;
		template.value.textContent = turn.value;
	}

	disposeTemplate(): void { }
}

/**
 * The session's latest turns as a VS Code list in a detail sheet: rows edge to edge and square,
 * the theme's own hover and selection; opening a row runs `onOpen` (jump to that turn).
 */
export function renderSessionTurnList(instantiationService: IInstantiationService, parent: HTMLElement, turns: readonly ISessionSheetTurn[], onOpen: (turn: ISessionSheetTurn) => void): IDisposable {
	const store = new DisposableStore();
	const title = append(parent, $('.volt-detail-section-title'));
	title.textContent = localize('voltAgent.sessionSheet.latestTurns', "Latest turns");
	const host = append(parent, $('.volt-detail-list'));
	// On a phone the rows' surfaces paint, not the list's rows (the class does nothing elsewhere).
	host.classList.add(VOLT_SEGMENT_LIST_CLASS);
	const height = turns.length * turnRowHeight();
	host.style.height = `${height}px`;
	const list = store.add(instantiationService.createInstance(WorkbenchList<ISessionSheetTurn>, 'voltSessionSheetTurns', host, new TurnDelegate(), [new TurnRenderer(turns.length)], {
		identityProvider: { getId: (turn: ISessionSheetTurn) => turn.turnId ?? String(turn.index) },
		multipleSelectionSupport: false,
		horizontalScrolling: false,
		alwaysConsumeMouseWheel: false,
		accessibilityProvider: {
			getWidgetAriaLabel: () => localize('voltAgent.sessionSheet.latestTurns', "Latest turns"),
			getAriaLabel: (turn: ISessionSheetTurn) => localize('voltAgent.sessionSheet.turnAria', "Turn {0}, {1}, {2}, {3}", turn.index, turn.title, turn.meta, turn.value),
		},
	}));
	list.layout(height);
	list.splice(0, 0, [...turns]);
	store.add(list.onDidOpen(e => e.element && onOpen(e.element)));
	store.add(toDisposable(() => {
		title.remove();
		host.remove();
	}));
	return store;
}
