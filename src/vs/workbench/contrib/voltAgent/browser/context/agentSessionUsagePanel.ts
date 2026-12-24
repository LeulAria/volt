/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { formatCost } from '../usage/agentUsageFormat.js';
import { formatContextTokens } from './agentContextUsage.js';
import { CHAT_BUDGET_NEAR } from '../../../../services/voltRuntime/common/audit/chatBudget.js';
import { ISessionAgentRow, ISessionAgentUsage, ISessionToolRow, ISessionUsageSummary, ISessionUsageTurn, SESSION_SPEND_KINDS, SessionSpend, SessionSpendKind } from './agentSessionUsage.js';

type SessionMetric = 'tokens' | 'cost';

const KIND_LABELS: Record<SessionSpendKind, string> = {
	input: localize('voltAgent.sessionUsage.input', "Input"),
	cacheRead: localize('voltAgent.sessionUsage.cacheRead', "Cache read"),
	cacheWrite: localize('voltAgent.sessionUsage.cacheWrite', "Cache write"),
	output: localize('voltAgent.sessionUsage.output', "Output"),
};

const KIND_CLASSES: Record<SessionSpendKind, string> = {
	input: 'kind-input',
	cacheRead: 'kind-cache-read',
	cacheWrite: 'kind-cache-write',
	output: 'kind-output',
};

export interface ISessionUsagePanelHost {
	close(): void;
	/** Scrolls the transcript to the turn a bar stands for. */
	revealTurn?(turnId: string): void;
	/** Opens a subagent row's chat. Absent: the rows are not links. */
	openAgent?(row: ISessionAgentRow): void;
}

/** What the panel shows beside the per-turn summary. */
export interface ISessionUsageExtras {
	/** The chat's main loop and its subagents. */
	readonly agents?: ISessionAgentUsage;
	readonly tools?: readonly ISessionToolRow[];
	/** The chat's budget (`volt.agent.chatBudgetUsd`), when one is set. */
	readonly budget?: { readonly budgetUsd: number; readonly spentUsd: number | undefined };
	/** What this request's subagents spent of theirs (`volt.agent.multitask.budgetUsd`), when one is set. */
	readonly subagentBudget?: ISubagentBudget;
}

export interface ISubagentBudget {
	readonly budgetUsd: number;
	readonly spentUsd: number;
}

interface IBudgetRow {
	readonly element: HTMLElement;
	readonly label: HTMLElement;
	readonly fill: HTMLElement;
}

/** Tools past this many are summed into one last row. */
const TOOL_ROWS_MAX = 10;

function taskStateLabel(state: string | undefined): string | undefined {
	switch (state) {
		case 'queued': return localize('voltAgent.sessionUsage.agentQueued', "queued");
		case 'running': return localize('voltAgent.sessionUsage.agentRunning', "running");
		case 'waiting': return localize('voltAgent.sessionUsage.agentWaiting', "waiting");
		case 'failed': return localize('voltAgent.sessionUsage.agentFailed', "failed");
		case 'cancelled': return localize('voltAgent.sessionUsage.agentCancelled', "stopped");
		case 'interrupted': return localize('voltAgent.sessionUsage.agentInterrupted', "interrupted");
		default: return undefined;
	}
}

/**
 * Session Usage: what the chat has cost so far. A column per turn, stacked by token kind, in
 * tokens or dollars. Hovering a column fills the readout and the breakdown with that turn;
 * hovering a token kind or a model lights its share of every column; a click jumps to the turn.
 */
export class AgentSessionUsagePanel extends Disposable {

	/** The big figure is the metric the toggle shows; the small one at the end is the other. */
	private readonly heroMain: HTMLElement;
	private readonly heroMainNote: HTMLElement;
	private readonly heroSide: HTMLElement;
	private readonly heroSideNote: HTMLElement;
	private readonly metricButtons = new Map<SessionMetric, HTMLButtonElement>();
	private readonly chart: HTMLElement;
	private readonly chartMax: HTMLElement;
	private readonly columns: HTMLElement;
	private readonly readout: HTMLElement;
	private readonly breakdownTitle: HTMLElement;
	private readonly breakdown: HTMLElement;
	private readonly modelsSection: HTMLElement;
	private readonly models: HTMLElement;
	private readonly budget: IBudgetRow;
	private readonly subagentBudget: IBudgetRow;
	private readonly agentsSection: HTMLElement;
	private readonly agents: HTMLElement;
	private readonly agentsNote: HTMLElement;
	private readonly toolsSection: HTMLElement;
	private readonly tools: HTMLElement;
	private readonly footnote: HTMLElement;

	private extras: ISessionUsageExtras = {};
	private summary: ISessionUsageSummary | undefined;
	private metric: SessionMetric = 'tokens';
	private hoveredTurn: number | undefined;
	private hoveredKind: SessionSpendKind | undefined;
	private hoveredModel: string | undefined;
	private columnEls: HTMLElement[] = [];
	private readonly chartStore = this._register(new DisposableStore());
	private readonly detailStore = this._register(new DisposableStore());
	private readonly modelStore = this._register(new DisposableStore());
	private readonly agentStore = this._register(new DisposableStore());

	constructor(panel: HTMLElement, private readonly host: ISessionUsagePanelHost) {
		super();
		panel.classList.add('volt-session-usage');

		const header = append(panel, $('.volt-agent-context-header'));
		append(header, $('span.title')).textContent = localize('voltAgent.sessionUsage.title', "Session Usage");
		const close = append(header, $('button.close')) as HTMLButtonElement;
		close.type = 'button';
		close.setAttribute('aria-label', localize('voltAgent.contextClose', "Close"));
		close.appendChild(renderIcon(Codicon.close));
		this._register(addDisposableListener(close, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.host.close();
		}));

		const hero = append(panel, $('.volt-session-usage-hero'));
		const mainStat = append(hero, $('.stat'));
		this.heroMain = append(mainStat, $('span.value'));
		this.heroMainNote = append(mainStat, $('span.note'));
		const sideStat = append(hero, $('.stat.end'));
		this.heroSide = append(sideStat, $('span.value'));
		this.heroSideNote = append(sideStat, $('span.note'));

		this.budget = this.createBudgetRow(panel);
		this.subagentBudget = this.createBudgetRow(panel);

		const toolbar = append(panel, $('.volt-session-usage-toolbar'));
		append(toolbar, $('span.caption')).textContent = localize('voltAgent.sessionUsage.perTurn', "Per turn");
		const segmented = append(toolbar, $('.volt-session-usage-metric'));
		segmented.setAttribute('role', 'radiogroup');
		for (const [metric, label] of [['tokens', localize('voltAgent.sessionUsage.tokens', "Tokens")], ['cost', localize('voltAgent.sessionUsage.cost', "Cost")]] as const) {
			const button = append(segmented, $('button')) as HTMLButtonElement;
			button.type = 'button';
			button.textContent = label;
			button.setAttribute('role', 'radio');
			this.metricButtons.set(metric, button);
			this._register(addDisposableListener(button, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				this.metric = metric;
				this.render();
			}));
		}

		this.chart = append(panel, $('.volt-session-usage-chart'));
		this.chartMax = append(this.chart, $('span.max'));
		append(this.chart, $('span.baseline'));
		this.columns = append(this.chart, $('.columns'));
		this._register(addDisposableListener(this.columns, 'mouseleave', () => this.setHoveredTurn(undefined)));

		this.readout = append(panel, $('.volt-session-usage-readout'));

		this.breakdownTitle = append(panel, $('.volt-session-usage-section'));
		this.breakdown = append(panel, $('.volt-agent-context-list.volt-session-usage-kinds'));

		this.modelsSection = append(panel, $('.volt-session-usage-section'));
		this.modelsSection.textContent = localize('voltAgent.sessionUsage.models', "Models");
		this.models = append(panel, $('.volt-session-usage-models'));

		this.agentsSection = append(panel, $('.volt-session-usage-section'));
		this.agentsSection.textContent = localize('voltAgent.sessionUsage.byAgent', "By agent");
		this.agents = append(panel, $('.volt-session-usage-models.volt-session-usage-agents'));
		this.agentsNote = append(panel, $('.volt-session-usage-footnote.section-note'));

		this.toolsSection = append(panel, $('.volt-session-usage-section'));
		this.toolsSection.textContent = localize('voltAgent.sessionUsage.byTool', "By tool (output size, estimated)");
		this.tools = append(panel, $('.volt-session-usage-models.volt-session-usage-tools'));

		this.footnote = append(panel, $('.volt-session-usage-footnote'));
	}

	update(summary: ISessionUsageSummary, extras: ISessionUsageExtras = {}): void {
		this.summary = summary;
		this.extras = extras;
		if (this.hoveredTurn !== undefined && this.hoveredTurn >= summary.turns.length) {
			this.hoveredTurn = undefined;
		}
		this.render();
	}

	private render(): void {
		const summary = this.summary;
		if (!summary) {
			return;
		}
		const priced = summary.turns.length - summary.unpricedTurns;
		const cost = priced ? formatCost(summary.costUsd) : '\u2014';
		const costNote = !priced
			? localize('voltAgent.sessionUsage.noPrice', "No price known")
			: summary.running
				? localize('voltAgent.sessionUsage.costSoFar', "Cost so far")
				: summary.reportedTurns === summary.turns.length
					? localize('voltAgent.sessionUsage.reported', "Cost reported by the agent")
					: localize('voltAgent.sessionUsage.estimated', "Estimated cost");
		// Claude counts a turn's tokens when it ends: until then a dash, not a zero.
		const pending = summary.turns.some(turn => turn.running && turn.uncounted);
		const tokens = summary.total > 0 || !summary.uncountedTurns ? formatContextTokens(summary.total) : '\u2014';
		const turns = summary.turns.length === 1
			? localize('voltAgent.sessionUsage.oneTurn', "Tokens · 1 turn")
			: localize('voltAgent.sessionUsage.turns', "Tokens · {0} turns", summary.turns.length);
		const tokensNote = !pending
			? turns
			: summary.total > 0
				? localize('voltAgent.sessionUsage.tokensSoFar', "Tokens so far · running turn counted when it ends")
				: localize('voltAgent.sessionUsage.tokensAtEnd', "Tokens counted when the turn ends");
		const [main, mainNote, side, sideNote] = this.metric === 'cost' ? [cost, costNote, tokens, tokensNote] : [tokens, tokensNote, cost, costNote];
		this.heroMain.textContent = main;
		this.heroMainNote.textContent = mainNote;
		this.heroSide.textContent = side;
		this.heroSideNote.textContent = sideNote;

		for (const [metric, button] of this.metricButtons) {
			button.classList.toggle('active', metric === this.metric);
			button.setAttribute('aria-checked', String(metric === this.metric));
		}

		this.renderChart(summary);
		this.renderDetail();
		this.renderModels(summary);
		this.renderBudget();
		this.renderAgents();
		this.renderTools();

		const notes: string[] = [];
		if (summary.reportedTurns > 0 && summary.reportedTurns < summary.turns.length) {
			notes.push(localize('voltAgent.sessionUsage.mixed', "Agent-reported cost where given, list prices otherwise."));
		} else if (summary.reportedTurns === 0 && priced > 0) {
			notes.push(localize('voltAgent.sessionUsage.listPrices', "At public API list prices; subscriptions bill differently."));
		}
		if (summary.partialTurns > 0) {
			notes.push(localize('voltAgent.sessionUsage.partial', "Some turns cost more than their counted tokens: the agent reports the cost of background subagents but not their tokens."));
		}
		const stoppedUncounted = summary.turns.filter(turn => turn.uncounted && !turn.running).length;
		if (stoppedUncounted > 0) {
			notes.push(stoppedUncounted === 1
				? localize('voltAgent.sessionUsage.uncountedOne', "1 turn ended before the agent counted its tokens.")
				: localize('voltAgent.sessionUsage.uncounted', "{0} turns ended before the agent counted their tokens.", stoppedUncounted));
		}
		if (summary.unpricedTurns > 0) {
			notes.push(summary.unpricedTurns === 1
				? localize('voltAgent.sessionUsage.unpricedOne', "1 turn has no known price.")
				: localize('voltAgent.sessionUsage.unpriced', "{0} turns have no known price.", summary.unpricedTurns));
		}
		this.footnote.textContent = notes.join(' ');
		this.footnote.hidden = notes.length === 0;
	}

	private value(turn: ISessionUsageTurn): number {
		return this.metric === 'cost' ? turn.costUsd ?? 0 : turn.total;
	}

	private format(value: number): string {
		return this.metric === 'cost' ? formatCost(value) : formatContextTokens(value);
	}

	private renderChart(summary: ISessionUsageSummary): void {
		const max = Math.max(0, ...summary.turns.map(turn => this.value(turn)));
		this.chartMax.textContent = max > 0 ? this.format(max) : '';
		this.chartStore.clear();
		this.columns.replaceChildren();
		this.columnEls = [];
		this.columns.classList.toggle('dense', summary.turns.length > 40);
		this.columns.classList.toggle('many', summary.turns.length > 16 && summary.turns.length <= 40);
		summary.turns.forEach((turn, at) => {
			const column = append(this.columns, $('.column'));
			column.classList.toggle('unpriced', this.metric === 'cost' ? turn.costUsd === undefined : turn.uncounted);
			column.classList.toggle('running', turn.running);
			column.setAttribute('role', 'button');
			column.tabIndex = -1;
			column.setAttribute('aria-label', localize('voltAgent.sessionUsage.turnLabel', "Turn {0}, {1}, {2}", turn.index, turn.modelLabel, this.format(this.value(turn))));
			const stack = append(column, $('.stack'));
			const value = this.value(turn);
			stack.style.height = max > 0 ? `${Math.max(value > 0 ? 3 : 0, (value / max) * 100)}%` : '0%';
			const parts: SessionSpend | undefined = this.metric === 'cost' ? turn.costByKind : turn.tokens;
			if (parts) {
				for (const kind of SESSION_SPEND_KINDS) {
					if (parts[kind] > 0) {
						const segment = append(stack, $(`.segment.${KIND_CLASSES[kind]}`));
						segment.style.flexGrow = String(parts[kind]);
					}
				}
			} else if (value > 0) {
				// A reported cost with no list rates to split it.
				append(stack, $('.segment.kind-other')).style.flexGrow = '1';
			}
			column.dataset.model = turn.modelKey;
			this.columnEls.push(column);
			this.chartStore.add(addDisposableListener(column, 'mouseenter', () => this.setHoveredTurn(at)));
			this.chartStore.add(addDisposableListener(column, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				if (turn.turnId) {
					this.host.revealTurn?.(turn.turnId);
				}
			}));
		});
		this.paintHighlight();
	}

	private setHoveredTurn(at: number | undefined): void {
		if (this.hoveredTurn === at) {
			return;
		}
		this.hoveredTurn = at;
		this.paintHighlight();
		this.renderDetail();
	}

	/** Dims what the pointer is not on: other turns, other kinds, other models. */
	private paintHighlight(): void {
		this.columns.classList.toggle('focus-turn', this.hoveredTurn !== undefined);
		this.columns.classList.toggle('focus-kind', this.hoveredKind !== undefined);
		this.columns.classList.toggle('focus-model', this.hoveredModel !== undefined);
		for (const kind of SESSION_SPEND_KINDS) {
			this.columns.classList.toggle(`focus-${KIND_CLASSES[kind]}`, this.hoveredKind === kind);
		}
		this.columnEls.forEach((column, at) => {
			column.classList.toggle('hovered', at === this.hoveredTurn);
			column.classList.toggle('model-match', column.dataset.model === this.hoveredModel);
		});
	}

	/** The readout and the token-kind rows: the hovered turn, else the whole session. */
	private renderDetail(): void {
		const summary = this.summary;
		if (!summary) {
			return;
		}
		const turn = this.hoveredTurn !== undefined ? summary.turns[this.hoveredTurn] : undefined;
		this.readout.replaceChildren();
		if (turn) {
			const line = append(this.readout, $('.line'));
			append(line, $('span.turn')).textContent = localize('voltAgent.sessionUsage.turn', "Turn {0}", turn.index);
			append(line, $('span.model')).textContent = turn.modelLabel;
			append(line, $('span.figure')).textContent = turn.uncounted && turn.costUsd !== undefined
				? (turn.running
					? localize('voltAgent.sessionUsage.turnRunning', "{0} so far · tokens when it ends", formatCost(turn.costUsd))
					: localize('voltAgent.sessionUsage.turnUncounted', "{0} · tokens not reported", formatCost(turn.costUsd)))
				: turn.costUsd !== undefined
					? localize('voltAgent.sessionUsage.turnFigure', "{0} tokens · {1}", formatContextTokens(turn.total), formatCost(turn.costUsd))
					: localize('voltAgent.sessionUsage.turnTokens', "{0} tokens", formatContextTokens(turn.total));
			append(this.readout, $('.prompt')).textContent = turn.prompt || '\u00a0';
		} else {
			append(this.readout, $('.hint')).textContent = summary.turns.length
				? localize('voltAgent.sessionUsage.hint', "Hover a bar to see that turn. Click it to jump there.")
				: localize('voltAgent.sessionUsage.empty', "No usage reported yet.");
		}

		this.breakdownTitle.textContent = turn
			? localize('voltAgent.sessionUsage.turnBreakdown', "Turn {0} by token type", turn.index)
			: localize('voltAgent.sessionUsage.breakdown', "By token type");
		const tokens = turn ? turn.tokens : summary.tokens;
		const costs = turn ? turn.costByKind : summary.costByKind;
		// Nothing counted yet: dashes, not a row of zeros.
		const uncounted = turn ? turn.uncounted : summary.total <= 0 && summary.uncountedTurns > 0;
		this.detailStore.clear();
		this.breakdown.replaceChildren();
		for (const kind of SESSION_SPEND_KINDS) {
			const row = append(this.breakdown, $('.row.volt-session-usage-kind'));
			row.classList.toggle('active', this.hoveredKind === kind);
			append(row, $(`span.swatch.${KIND_CLASSES[kind]}`));
			append(row, $('span.label')).textContent = KIND_LABELS[kind];
			append(row, $('span.count')).textContent = uncounted ? '\u2014' : formatContextTokens(tokens[kind]);
			append(row, $('span.cost')).textContent = costs && costs[kind] > 0 ? formatCost(costs[kind]) : '\u2014';
			this.detailStore.add(addDisposableListener(row, 'mouseenter', () => {
				this.hoveredKind = kind;
				row.classList.add('active');
				this.paintHighlight();
			}));
			this.detailStore.add(addDisposableListener(row, 'mouseleave', () => {
				this.hoveredKind = undefined;
				row.classList.remove('active');
				this.paintHighlight();
			}));
		}
	}

	private renderModels(summary: ISessionUsageSummary): void {
		this.modelStore.clear();
		this.models.replaceChildren();
		this.modelsSection.hidden = summary.models.length === 0;
		const whole = summary.models.reduce((sum, model) => sum + (this.metric === 'cost' ? model.costUsd : model.total), 0);
		for (const model of summary.models) {
			const row = append(this.models, $('.model'));
			const top = append(row, $('.top'));
			append(top, $('span.name')).textContent = model.label;
			append(top, $('span.meta')).textContent = model.turns === 1
				? localize('voltAgent.sessionUsage.modelOneTurn', "1 turn")
				: localize('voltAgent.sessionUsage.modelTurns', "{0} turns", model.turns);
			append(top, $('span.count')).textContent = model.total > 0 ? formatContextTokens(model.total) : '\u2014';
			append(top, $('span.cost')).textContent = model.unpricedTurns === model.turns ? '\u2014' : formatCost(model.costUsd);
			const track = append(row, $('.share'));
			const part = this.metric === 'cost' ? model.costUsd : model.total;
			const fill = append(track, $('.fill'));
			fill.style.width = whole > 0 ? `${Math.max(part > 0 ? 2 : 0, (part / whole) * 100)}%` : '0%';
			this.modelStore.add(addDisposableListener(row, 'mouseenter', () => {
				this.hoveredModel = model.key;
				this.paintHighlight();
			}));
			this.modelStore.add(addDisposableListener(row, 'mouseleave', () => {
				this.hoveredModel = undefined;
				this.paintHighlight();
			}));
		}
	}

	private createBudgetRow(panel: HTMLElement): IBudgetRow {
		const element = append(panel, $('.volt-session-usage-budget'));
		element.hidden = true;
		const label = append(element, $('span.label'));
		return { element, label, fill: append(append(element, $('.track')), $('.fill')) };
	}

	/** "$3.20 of $5.00 budget" over a thin bar: warning colour from 80%, error colour past the budget. The subagents' budget, when set, gets the same line. */
	private renderBudget(): void {
		const { budget, subagentBudget } = this.extras;
		const spent = budget?.spentUsd;
		this.paintBudget(this.budget, budget && {
			label: spent === undefined
				? localize('voltAgent.sessionUsage.budgetUnknown', "{0} budget \u00b7 no price known yet", formatCost(budget.budgetUsd))
				: localize('voltAgent.sessionUsage.budgetOf', "{0} of {1} budget", formatCost(spent), formatCost(budget.budgetUsd)),
			share: (spent ?? 0) / budget.budgetUsd,
		});
		this.paintBudget(this.subagentBudget, subagentBudget && {
			label: localize('voltAgent.sessionUsage.subagentBudgetOf', "Subagents, this request: {0} of {1} budget", formatCost(subagentBudget.spentUsd), formatCost(subagentBudget.budgetUsd)),
			share: subagentBudget.spentUsd / subagentBudget.budgetUsd,
		});
	}

	private paintBudget(row: IBudgetRow, value: { readonly label: string; readonly share: number } | undefined): void {
		row.element.hidden = !value;
		if (!value) {
			return;
		}
		row.label.textContent = value.label;
		row.element.classList.toggle('near', value.share >= CHAT_BUDGET_NEAR && value.share < 1);
		row.element.classList.toggle('over', value.share >= 1);
		row.fill.style.width = `${Math.min(100, Math.max(0, value.share * 100))}%`;
	}

	private renderAgents(): void {
		this.agentStore.clear();
		this.agents.replaceChildren();
		const usage = this.extras.agents;
		// The chat's own row alone says nothing the hero does not.
		const rows = usage && usage.rows.length > 1 ? usage.rows : [];
		this.agentsSection.hidden = rows.length === 0;
		this.agents.hidden = rows.length === 0;
		this.agentsNote.hidden = rows.length === 0;
		if (!usage || !rows.length) {
			return;
		}
		const part = (row: ISessionAgentRow) => (this.metric === 'cost' ? row.costUsd : row.tokens) ?? 0;
		const whole = rows.reduce((sum, row) => sum + part(row), 0);
		for (const row of rows) {
			const el = append(this.agents, $('.model'));
			const top = append(el, $('.top'));
			const name = append(top, $('span.name'));
			name.textContent = row.self ? localize('voltAgent.sessionUsage.thisChat', "This chat") : row.title || row.kind || localize('voltAgent.sessionUsage.subagent', "Subagent");
			if (row.depth > 0) {
				name.style.paddingLeft = `${Math.min(row.depth, 4) * 12}px`;
			}
			const meta: string[] = [];
			if (row.modelLabel) {
				meta.push(row.modelLabel);
			}
			const state = taskStateLabel(row.state);
			if (state) {
				meta.push(state);
			}
			if (row.includesUnreported) {
				meta.push(localize('voltAgent.sessionUsage.includesSubagents', "includes subagents that report no usage"));
			}
			if (row.unreported) {
				meta.push(localize('voltAgent.sessionUsage.agentUnreported', "counted in the chat that ran it"));
			} else if (row.priced === 'list') {
				meta.push(localize('voltAgent.sessionUsage.agentListPrice', "list price"));
			}
			append(top, $('span.meta')).textContent = meta.join(' \u00b7 ');
			append(top, $('span.count')).textContent = row.tokens !== undefined && row.tokens > 0 ? formatContextTokens(row.tokens) : '\u2014';
			append(top, $('span.cost')).textContent = row.costUsd !== undefined ? formatCost(row.costUsd) : '\u2014';
			const fill = append(append(el, $('.share')), $('.fill'));
			const value = part(row);
			fill.style.width = whole > 0 ? `${Math.max(value > 0 ? 2 : 0, (value / whole) * 100)}%` : '0%';
			if (!row.self && row.taskId && this.host.openAgent) {
				el.classList.add('link');
				el.setAttribute('role', 'button');
				el.tabIndex = 0;
				const open = (e: Event) => {
					e.preventDefault();
					e.stopPropagation();
					this.host.openAgent?.(row);
				};
				this.agentStore.add(addDisposableListener(el, 'click', open));
				this.agentStore.add(addDisposableListener(el, 'keydown', e => {
					if (e.key === 'Enter' || e.key === ' ') {
						open(e);
					}
				}));
			}
		}
		const notes: string[] = [];
		if (usage.voltSubagents > 0) {
			notes.push(usage.priced
				? localize('voltAgent.sessionUsage.agentsTotal', "Volt subagents run in their own chats: their spend is not in the turns above. This chat with its subagents: {0}.", formatCost(usage.costUsd))
				: localize('voltAgent.sessionUsage.agentsTotalTokens', "Volt subagents run in their own chats: their spend is not in the turns above. This chat with its subagents: {0} tokens.", formatContextTokens(usage.tokens)));
		}
		if (usage.unreportedSubagents > 0) {
			notes.push(localize('voltAgent.sessionUsage.agentsUnreported', "The agent's own subagents report no usage: what they spent is inside the turn that ran them."));
		}
		this.agentsNote.textContent = notes.join(' ');
		this.agentsNote.hidden = notes.length === 0;
	}

	/** Output size per tool. No dollars: what a tool returned is read as input on later calls, not billed by itself. */
	private renderTools(): void {
		this.tools.replaceChildren();
		const all = this.extras.tools ?? [];
		this.toolsSection.hidden = all.length === 0;
		this.tools.hidden = all.length === 0;
		if (!all.length) {
			return;
		}
		const rows: ISessionToolRow[] = all.slice(0, TOOL_ROWS_MAX);
		const rest = all.slice(TOOL_ROWS_MAX);
		if (rest.length) {
			rows.push({
				key: '',
				label: localize('voltAgent.sessionUsage.otherTools', "{0} other tools", rest.length),
				calls: rest.reduce((sum, row) => sum + row.calls, 0),
				errors: rest.reduce((sum, row) => sum + row.errors, 0),
				chars: rest.reduce((sum, row) => sum + row.chars, 0),
				estimatedTokens: rest.reduce((sum, row) => sum + row.estimatedTokens, 0),
			});
		}
		const whole = all.reduce((sum, row) => sum + row.estimatedTokens, 0);
		for (const row of rows) {
			const el = append(this.tools, $('.model'));
			const top = append(el, $('.top'));
			append(top, $('span.name')).textContent = row.label;
			const calls = row.calls === 1
				? localize('voltAgent.sessionUsage.toolOneCall', "1 call")
				: localize('voltAgent.sessionUsage.toolCalls', "{0} calls", row.calls);
			append(top, $('span.meta')).textContent = row.errors > 0
				? localize('voltAgent.sessionUsage.toolFailed', "{0} \u00b7 {1} failed", calls, row.errors)
				: calls;
			append(top, $('span.count')).textContent = localize('voltAgent.sessionUsage.toolTokens', "~{0} tokens", formatContextTokens(row.estimatedTokens));
			append(top, $('span.cost')).textContent = localize('voltAgent.sessionUsage.toolChars', "{0} chars", formatContextTokens(row.chars));
			const fill = append(append(el, $('.share')), $('.fill'));
			fill.style.width = whole > 0 ? `${Math.max(row.estimatedTokens > 0 ? 2 : 0, (row.estimatedTokens / whole) * 100)}%` : '0%';
		}
	}
}

/** Lucide `chart-column`: the Session Usage button beside the context meter. */
export function createSessionUsageIcon(doc: Document): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = doc.createElementNS(ns, 'svg');
	for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
		svg.setAttribute(key, value);
	}
	for (const d of ['M3 3v16a2 2 0 0 0 2 2h16', 'M18 17V9', 'M13 17V5', 'M8 17v-3']) {
		const path = doc.createElementNS(ns, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}
