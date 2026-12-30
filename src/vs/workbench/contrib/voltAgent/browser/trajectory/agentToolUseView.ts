/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { ITreeNode, ITreeRenderer, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../../common/views.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { auditToolUse, IToolUseAudit, ToolUseIssue } from '../../../../services/voltRuntime/common/toolIntel/toolAudit.js';
import { IToolSummary } from '../../../../services/voltRuntime/common/toolIntel/toolEngine.js';
import { TOOL_REPORT_NAME } from '../../../../services/voltRuntime/common/toolIntel/toolIntelTools.js';
import { IVoltTrajectoryService } from '../../../../services/voltRuntime/common/trajectory.js';
import { AgentEditorInput } from '../editor/agentEditorInput.js';
import { agentToolsSessionOnScreen } from '../workspace/agentSurfaceHost.js';
import { formatMs, formatTokens } from './agentTrajectoryView.js';
import '../media/agentToolUse.css';

interface IRow {
	readonly id: string;
	readonly label: string;
	readonly detail?: string;
	readonly value?: string;
	readonly icon?: ThemeIcon;
	readonly tone?: 'warning' | 'error' | 'ok';
	readonly children?: readonly IRow[];
	/** Starts folded. */
	readonly folded?: boolean;
}

const ISSUES: Readonly<Record<ToolUseIssue, (better: string) => string>> = {
	repeated: () => localize('voltToolUse.repeated', "Read again though nothing had changed"),
	shell: better => localize('voltToolUse.shell', "Shell command where {0} does it better", better),
	'failed-again': () => localize('voltToolUse.failedAgain', "Failed again the same way"),
	'one-by-one': better => localize('voltToolUse.oneByOne', "Could have been together: {0}", better),
};

/** What the view shows, as rows: how well this chat's agents used their tools, and what Volt's tool engine did about it. */
export function toolUseRows(audit: IToolUseAudit, engine: IToolSummary | undefined): IRow[] {
	const share = (n: number, of: number) => of ? `${Math.round(n / of * 100)}%` : '-';
	const fact = (id: string, label: string, value: string, detail?: string): IRow => ({ id, label, value, detail });
	const failures = Object.entries(audit.failures).map(([why, n]) => `${why} ${n}`).join(', ');
	return [
		{
			id: 'overview', label: localize('voltToolUse.overview', "Overview"), children: [
				fact('score', localize('voltToolUse.score', "Calls With Nothing to Improve"), `${Math.round(audit.score * 100)}%`),
				fact('calls', localize('voltToolUse.calls', "Tool Calls"), String(audit.calls)),
				fact('failed', localize('voltToolUse.failed', "Failed"), `${audit.failed}`, failures || undefined),
				fact('together', localize('voltToolUse.together', "Answers With Several Calls at Once"), share(audit.together.several, audit.together.answers)),
				fact('context', localize('voltToolUse.context', "Results Put Into Context"), localize('voltToolUse.tokens', "{0} tokens", formatTokens(Math.round(audit.chars / 4)))),
				fact('time', localize('voltToolUse.time', "Time in Tools"), formatMs(audit.ms)),
			],
		},
		...(audit.findings.length ? [{
			id: 'findings', label: localize('voltToolUse.findings', "To Improve"), value: String(audit.findings.length),
			children: audit.findings.slice(-100).reverse().map((finding, i): IRow => ({ id: `finding ${finding.at} ${i}`, label: finding.tool, detail: `${ISSUES[finding.issue](finding.better)}${finding.what ? `: ${finding.what}` : ''}`, value: formatMs(finding.ms), icon: Codicon.warning, tone: 'warning' })),
		}] : []),
		{
			id: 'tools', label: localize('voltToolUse.tools', "Tools"), value: String(audit.tools.length),
			children: audit.tools.map((tool): IRow => ({
				id: `tool ${tool.tool}`, label: tool.tool, value: formatMs(tool.ms / tool.calls), icon: Codicon.tools,
				detail: `${tool.calls === 1 ? localize('voltToolUse.once', "1 call") : localize('voltToolUse.times', "{0} calls", tool.calls)}${tool.failed ? localize('voltToolUse.someFailed', ", {0} failed", tool.failed) : ''}, ${localize('voltToolUse.tokensEach', "{0} tokens each", formatTokens(Math.round(tool.chars / 4 / tool.calls)))}`,
			})),
		},
		...(engine?.records.length ? [{
			id: 'decisions', label: localize('voltToolUse.decisions', "Volt's Decisions"), value: String(engine.records.length),
			children: engine.records.slice().reverse().map((record): IRow => ({
				id: `record ${record.id}`, label: record.tool, value: formatMs(record.ms), icon: record.ok ? Codicon.pass : Codicon.error, tone: record.ok ? 'ok' : 'error',
				detail: [{ ran: undefined, shared: localize('voltToolUse.shared', "Shared"), answered: undefined, stopped: localize('voltToolUse.stopped', "Not run") }[record.decision], record.failure, record.redundant ? localize('voltToolUse.redundant', "same read as before") : undefined, ...(record.notes ?? [])].filter(part => !!part).join(', ') || undefined,
			})),
		}] : []),
		...(engine ? [{
			id: 'saved', label: localize('voltToolUse.saved', "Saved and Learned, All Chats"), folded: true, children: [
				fact('repaired', localize('voltToolUse.repaired', "Calls Repaired"), String(engine.saved.repaired)),
				fact('sharedCalls', localize('voltToolUse.sharedCalls', "Equal Reads Answered Once"), String(engine.saved.shared)),
				fact('stoppedCalls', localize('voltToolUse.stoppedCalls', "Repeated Mistakes Not Run"), String(engine.saved.repeated)),
				fact('retries', localize('voltToolUse.retries', "Dropped Connections Recovered"), `${engine.saved.recovered} / ${engine.saved.retried}`),
				fact('batched', localize('voltToolUse.batched', "Calls Made in Batches"), String(engine.saved.batched)),
				fact('kept', localize('voltToolUse.kept', "Long Results Kept Out of Context"), localize('voltToolUse.tokens', "{0} tokens", formatTokens(Math.round(engine.saved.chars / 4)))),
				...(engine.found.asked ? [fact('found', localize('voltToolUse.found', "Suggested Tool Used Next"), share(engine.found.used, engine.found.asked), localize('voltToolUse.foundFirst', "first choice {0}", share(engine.found.first, engine.found.asked)))] : []),
				...engine.learned.map((item, i): IRow => ({ id: `learned ${i}`, label: item.tool, detail: item.what, value: String(item.times), icon: Codicon.lightbulb })),
			],
		}] : []),
	];
}

interface ITemplate { readonly root: HTMLElement; readonly icon: HTMLElement; readonly label: HTMLElement; readonly detail: HTMLElement; readonly value: HTMLElement }

class RowRenderer implements ITreeRenderer<IRow, void, ITemplate> {
	readonly templateId = 'row';
	renderTemplate(container: HTMLElement): ITemplate {
		const root = append(container, $('.volt-tool-use-row'));
		return { root, icon: append(root, $('span.icon')), label: append(root, $('span.label')), detail: append(root, $('span.detail')), value: append(root, $('span.value')) };
	}
	renderElement({ element }: ITreeNode<IRow, void>, _index: number, template: ITemplate): void {
		template.root.classList.toggle('section', !!element.children);
		template.root.dataset.tone = element.tone ?? '';
		template.icon.replaceChildren(...(element.icon ? [renderIcon(element.icon)] : []));
		template.icon.style.display = element.icon ? '' : 'none';
		template.label.textContent = element.label;
		template.detail.textContent = element.detail ?? '';
		template.root.classList.toggle('plain', !element.detail);
		template.root.title = element.detail ?? '';
		template.value.textContent = element.value ?? '';
	}
	disposeTemplate(): void { }
}

class RowDelegate implements IListVirtualDelegate<IRow> {
	getHeight(): number { return 22; }
	getTemplateId(): string { return 'row'; }
}

/** The Tool Use view: beside the Trajectory, for the chat on screen. */
export class AgentToolUseViewPane extends ViewPane {

	static readonly ID = 'workbench.view.voltToolUse';

	private tree: WorkbenchObjectTree<IRow, void> | undefined;
	private empty: HTMLElement | undefined;
	private host: HTMLElement | undefined;
	private shown: string | undefined;
	private turn = 0;
	private readonly soon = this._register(new RunOnceScheduler(() => void this.draw(), 400));

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IVoltTrajectoryService private readonly trajectory: IVoltTrajectoryService,
		@IVoltHostToolService private readonly hostTools: IVoltHostToolService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(this.trajectory.onDidChange(chat => { if (chat === this.shown || !this.shown) { this.later(); } }));
		this._register(this.editorService.onDidActiveEditorChange(() => this.later()));
		this._register(this.onDidChangeBodyVisibility(() => this.later()));
	}

	private later(): void {
		if (this.isBodyVisible() && !this.soon.isScheduled()) {
			this.soon.schedule();
		}
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const root = append(container, $('.volt-tool-use'));
		this.empty = append(root, $('.volt-tool-use-empty'));
		this.host = append(root, $('.volt-tool-use-tree'));
		this.tree = this._register(this.instantiationService.createInstance(WorkbenchObjectTree<IRow, void>, 'VoltToolUse', this.host, new RowDelegate(), [new RowRenderer()], {
			identityProvider: { getId: row => row.id }, multipleSelectionSupport: false, horizontalScrolling: false,
			accessibilityProvider: { getAriaLabel: row => [row.label, row.detail, row.value].filter(part => !!part).join(', '), getWidgetAriaLabel: () => localize('voltToolUse.aria', "Tool use") },
		}));
		void this.draw();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		if (this.host) {
			this.host.style.height = `${height}px`;
		}
		this.tree?.layout(height, width);
	}

	private chat(): string | undefined {
		const active = this.editorService.activeEditor;
		return (active instanceof AgentEditorInput ? active.sessionId : agentToolsSessionOnScreen()) ?? this.shown ?? this.trajectory.chats()[0]?.sessionId;
	}

	private async draw(): Promise<void> {
		if (!this.tree || !this.isBodyVisible()) {
			return;
		}
		const turn = ++this.turn, chat = this.shown = this.chat();
		const audit = auditToolUse(chat ? this.trajectory.requests(chat) : []);
		// Read where the agents run: this window, or the agent server.
		const answer = chat ? await this.hostTools.invokeTool(TOOL_REPORT_NAME, { format: 'json' }, { sessionId: chat, source: 'native' }).catch(() => undefined) : undefined;
		if (turn !== this.turn || this._store.isDisposed) {
			return;
		}
		let engine: IToolSummary | undefined;
		try {
			engine = answer?.text ? JSON.parse(answer.text) as IToolSummary : undefined;
		} catch {
			// An older server: the audit alone.
		}
		const nothing = !audit.calls && !engine?.calls;
		this.empty!.textContent = nothing ? localize('voltToolUse.empty', "The agents of this chat have not used a tool since Volt started.") : '';
		this.empty!.style.display = nothing ? '' : 'none';
		this.host!.style.display = nothing ? 'none' : '';
		this.tree.setChildren(null, (nothing ? [] : toolUseRows(audit, engine)).map(row => ({
			element: row, collapsible: true, collapsed: row.folded ? ObjectTreeElementCollapseState.PreserveOrCollapsed : ObjectTreeElementCollapseState.PreserveOrExpanded, children: row.children?.map(element => ({ element })),
		})));
	}
}
