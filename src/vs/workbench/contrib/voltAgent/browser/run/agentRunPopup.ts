/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentRunPopup.css';
import { $, addDisposableListener, append, EventHelper, getWindow, reset } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { HighlightedLabel } from '../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { IMatch } from '../../../../../base/common/filters.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { localize } from '../../../../../nls.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickWidget } from '../../../../../platform/quickinput/common/quickInput.js';
import { quickInputListFocusBackground, quickInputListFocusForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { ICustomRunScript, searchRunEntries } from '../../common/agentRunScripts.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { createVoltButton } from '../chrome/voltButton.js';
import type { IAgentRunTarget } from './agentRunService.js';

const ROW_HEIGHT = 26;
const MAX_ROWS = 18;
const MAX_RESULTS = 200;

export interface IRunPopupAction {
	readonly icon: ThemeIcon;
	readonly label: string;
	readonly run?: () => void;
	/** Edits this execution. */
	readonly edit?: ICustomRunScript;
}

/** A row of the popup: a folder of scripts, or something that runs. */
export interface IRunPopupEntry {
	readonly id: string;
	readonly label: string;
	/** What it does, dimmed after the name. */
	readonly detail?: string;
	/** The file a script comes from, shown while searching. */
	readonly source?: string;
	/** At the row's end: "Running", "Last run". */
	readonly meta?: string;
	readonly icon?: ThemeIcon;
	/** Drawn with the icon theme's icon for this file, in place of `icon`. */
	readonly resource?: URI;
	readonly tone?: 'run' | 'live' | 'quiet';
	readonly count?: number;
	readonly children?: readonly IRunPopupEntry[];
	/** Open until the user folds it. */
	readonly open?: boolean;
	/** Repeats another row, so searching leaves it out. */
	readonly duplicate?: boolean;
	readonly run?: () => Promise<unknown> | void;
	readonly actions?: readonly IRunPopupAction[];
}

export interface IRunPopupHost {
	readonly target: IAgentRunTarget;
	readonly name: string;
	readonly onDidChange: Event<void>;
	entries(): Promise<readonly IRunPopupEntry[]>;
	/** Reads the project's scripts and debuggers again; the rows update as each is in. */
	refresh(): readonly Promise<void>[];
	/** Add Execution (or edits one): takes this window over. */
	add(editing?: ICustomRunScript): void;
	/** Generate with AI, likewise. */
	generate(): void;
}

/** Which folders the user opened or closed, per project, while the window lives. */
const foldStates = new Map<string, Map<string, boolean>>();

/**
 * The Run popup, in the quick input's own window like the Command Palette: the project's scripts as
 * the sidebar's Scripts tree, searched flat, with Add Execution and Generate with AI beside the
 * search. Both go on in the same window (agentRunSteps.ts).
 */
export class AgentRunPopup extends Disposable {

	private readonly widget: IQuickWidget;
	private readonly root = $('.volt-run-popup');
	private readonly search: HTMLInputElement;
	private readonly treeHost: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly tree: WorkbenchObjectTree<IRunPopupEntry>;
	private readonly folds: Map<string, boolean>;
	private readonly updateSoon = this._register(new RunOnceScheduler(() => void this.update(), 50));
	private entries: readonly IRunPopupEntry[] = [];
	private updateGen = 0;
	/** The user moved through the rows: an update keeps the row they are on. */
	private moved = false;
	private rendering = false;

	constructor(
		private readonly host: IRunPopupHost,
		@IQuickInputService quickInputService: IQuickInputService,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		const project = host.target.project.toString();
		this.folds = foldStates.get(project) ?? new Map();
		foldStates.set(project, this.folds);

		const head = append(this.root, $('.volt-run-popup-head'));
		append(head, $('span.volt-run-popup-search-icon')).appendChild(renderIcon(Codicon.search));
		this.search = append(head, $('input.volt-run-popup-search')) as HTMLInputElement;
		this.search.type = 'text';
		this.search.spellcheck = false;
		this.search.placeholder = localize('agentRun.searchScripts', "Run a script in {0}", host.name);
		this.search.setAttribute('aria-label', this.search.placeholder);
		this.addHeadButton(head, Codicon.robot, localize('agentRun.generate', "Generate with AI"), () => host.generate());
		this.addHeadButton(head, Codicon.add, localize('agentRun.addExecution', "Add Execution"), () => host.add());

		this.treeHost = append(this.root, $('.volt-run-popup-tree'));
		this.empty = append(this.root, $('.volt-run-popup-empty'));
		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<IRunPopupEntry>,
			'voltAgentRunPopup',
			this.treeHost,
			new RunEntryDelegate(),
			[instantiationService.createInstance(RunEntryRenderer, () => this.search.value.trim(), action => this.runAction(action))],
			{
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('agentRun.scripts', "Scripts"),
					getAriaLabel: (entry: IRunPopupEntry) => [entry.label, entry.detail, entry.source, entry.meta].filter(Boolean).join(', '),
				},
				identityProvider: { getId: (entry: IRunPopupEntry) => entry.id },
				horizontalScrolling: false,
				multipleSelectionSupport: false,
				findWidgetEnabled: false,
				hideTwistiesOfChildlessElements: true,
				renderIndentGuides: RenderIndentGuides.Always,
				indent: 20,
				// The search box keeps the focus, so its row is drawn as the Command Palette draws its own.
				overrideStyles: { listInactiveFocusBackground: quickInputListFocusBackground, listFocusBackground: quickInputListFocusBackground, listFocusForeground: quickInputListFocusForeground },
			},
		));
		this._register(this.tree.onDidOpen(e => {
			if (e.element?.run) {
				this.start(e.element);
			}
		}));
		this._register(this.tree.onDidFocus(() => this.search.focus()));
		this._register(this.tree.onDidChangeContentHeight(() => this.layout()));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const entry = e.node.element;
			if (entry && !this.rendering && !this.search.value.trim()) {
				this.folds.set(entry.id, !e.node.collapsed);
			}
		}));
		this._register(addDisposableListener(this.search, 'input', () => {
			this.moved = false;
			this.render();
		}));
		this._register(addDisposableListener(this.search, 'keydown', e => this.onSearchKey(new StandardKeyboardEvent(e))));

		this.widget = this._register(quickInputService.createQuickWidget());
		this.widget.widget = this.root;
		this._register(this.widget.onDidHide(() => this.dispose()));
		this._register(host.onDidChange(() => this.updateSoon.schedule()));
	}

	show(): void {
		this.widget.show();
		this.search.focus();
		this._register(addDisposableListener(getWindow(this.root), 'resize', () => this.layout()));
		void this.update();
		for (const read of this.host.refresh()) {
			void read.then(() => this.update(), () => undefined);
		}
	}

	private addHeadButton(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => void): void {
		const button = this._register(createVoltButton(parent, 'outline', { supportIcons: true }));
		button.label = `$(${icon.id}) ${label}`;
		this._register(button.onDidClick(run));
	}

	//#region List

	private async update(): Promise<void> {
		if (this._store.isDisposed) {
			return;
		}
		const gen = ++this.updateGen;
		const entries = await this.host.entries();
		if (gen === this.updateGen && !this._store.isDisposed) {
			this.entries = entries;
			this.render();
		}
	}

	private render(): void {
		const query = this.search.value.trim();
		const focused = this.moved ? this.tree.getFocus()[0]?.id : undefined;
		let rows: IObjectTreeElement<IRunPopupEntry>[];
		if (query) {
			const leaves: IRunPopupEntry[] = [];
			const collect = (entry: IRunPopupEntry) => entry.children ? entry.children.forEach(collect) : entry.run && !entry.duplicate && leaves.push(entry);
			this.entries.forEach(collect);
			rows = searchRunEntries(leaves, query, MAX_RESULTS).map(element => ({ element }));
		} else {
			const toRow = (element: IRunPopupEntry): IObjectTreeElement<IRunPopupEntry> => ({
				element,
				collapsible: !!element.children,
				collapsed: !!element.children && !(this.folds.get(element.id) ?? element.open ?? false),
				children: element.children?.map(toRow),
			});
			rows = this.entries.map(toRow);
		}
		this.rendering = true;
		this.tree.setChildren(null, rows);
		this.rendering = false;
		this.root.classList.toggle('searching', !!query);
		this.empty.textContent = rows.length ? '' : localize('agentRun.noMatch', "No script matches. Add it as an execution, or let AI write it.");
		const target = rows.length ? this.find(focused) ?? rows[0].element : undefined;
		this.tree.setFocus(target ? [target] : []);
		if (!focused) {
			this.tree.scrollTop = 0;
		}
		this.layout();
	}

	/** The visible row with this id. */
	private find(id: string | undefined): IRunPopupEntry | undefined {
		if (!id) {
			return undefined;
		}
		const visit = (node: ITreeNode<IRunPopupEntry | null, void>): IRunPopupEntry | undefined => {
			for (const child of node.children) {
				if (child.element?.id === id) {
					return child.element;
				}
				const inside = child.collapsed ? undefined : visit(child);
				if (inside) {
					return inside;
				}
			}
			return undefined;
		};
		return visit(this.tree.getNode());
	}

	private layout(): void {
		const room = Math.floor(getWindow(this.root).innerHeight * 0.6 / ROW_HEIGHT);
		const height = Math.min(this.tree.contentHeight, Math.max(4, Math.min(MAX_ROWS, room)) * ROW_HEIGHT);
		this.treeHost.style.height = `${height}px`;
		this.tree.layout(height, this.treeHost.clientWidth || undefined);
	}

	private onSearchKey(e: StandardKeyboardEvent): void {
		const focused = this.tree.getFocus()[0] ?? undefined;
		const atEnd = this.search.selectionStart === this.search.value.length && this.search.selectionEnd === this.search.value.length;
		const move = (go: () => void) => {
			go();
			this.moved = true;
			const next = this.tree.getFocus()[0];
			if (next) {
				this.tree.reveal(next);
			}
		};
		switch (e.keyCode) {
			case KeyCode.DownArrow: move(() => this.tree.focusNext(1, true)); break;
			case KeyCode.UpArrow: move(() => this.tree.focusPrevious(1, true)); break;
			case KeyCode.PageDown: move(() => void this.tree.focusNextPage()); break;
			case KeyCode.PageUp: move(() => void this.tree.focusPreviousPage()); break;
			case KeyCode.RightArrow:
				if (!focused?.children || !atEnd || !this.tree.isCollapsed(focused)) {
					return;
				}
				move(() => this.tree.expand(focused));
				break;
			case KeyCode.LeftArrow: {
				// With text in the box the arrow moves its caret.
				if (!focused || this.search.value) {
					return;
				}
				const parent = this.tree.getParentElement(focused);
				if (focused.children && !this.tree.isCollapsed(focused)) {
					move(() => this.tree.collapse(focused));
				} else if (parent) {
					move(() => this.tree.setFocus([parent]));
				}
				break;
			}
			case KeyCode.Enter:
				if (e.browserEvent.isComposing) {
					return;
				}
				if (focused?.children) {
					move(() => this.tree.toggleCollapsed(focused));
				} else if (focused?.run) {
					this.start(focused);
				}
				break;
			default: return;
		}
		EventHelper.stop(e.browserEvent, true);
	}

	private start(entry: IRunPopupEntry): void {
		const run = entry.run!;
		this.widget.hide();
		this.report(run());
	}

	private report(result: Promise<unknown> | void): void {
		void Promise.resolve(result).catch(err => this.notificationService.error(localize('agentRun.runFailed', "Could not run it: {0}", err instanceof Error ? err.message : String(err))));
	}

	private runAction(action: IRunPopupAction): void {
		if (action.edit) {
			this.host.add(action.edit);
			return;
		}
		action.run?.();
		this.updateSoon.schedule();
		this.search.focus();
	}

	//#endregion
}

class RunEntryDelegate implements IListVirtualDelegate<IRunPopupEntry> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return RunEntryRenderer.TEMPLATE_ID;
	}
}

interface IRunEntryTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HighlightedLabel;
	readonly detail: HTMLElement;
	readonly meta: HTMLElement;
	readonly count: HTMLElement;
	readonly actions: HTMLElement;
	readonly element: DisposableStore;
	readonly store: DisposableStore;
}

class RunEntryRenderer implements ITreeRenderer<IRunPopupEntry, void, IRunEntryTemplate> {
	static readonly TEMPLATE_ID = 'voltAgentRunEntry';
	readonly templateId = RunEntryRenderer.TEMPLATE_ID;

	constructor(
		private readonly query: () => string,
		private readonly onAction: (action: IRunPopupAction) => void,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
	) { }

	renderTemplate(container: HTMLElement): IRunEntryTemplate {
		const store = new DisposableStore();
		const row = append(container, $('.volt-run-popup-row'));
		const icon = append(row, $('span.volt-run-popup-icon'));
		const label = store.add(new HighlightedLabel(append(row, $('span.volt-run-popup-label'))));
		const detail = append(row, $('span.volt-run-popup-detail'));
		const meta = append(row, $('span.volt-run-popup-meta'));
		const actions = append(row, $('span.volt-run-popup-actions'));
		const count = append(row, $('span.volt-run-popup-count'));
		return { row, icon, label, detail, meta, count, actions, element: store.add(new DisposableStore()), store };
	}

	renderElement(node: ITreeNode<IRunPopupEntry, void>, _index: number, template: IRunEntryTemplate): void {
		const entry = node.element;
		const query = this.query();
		template.element.clear();
		template.row.className = `volt-run-popup-row${entry.tone ? ` ${entry.tone}` : ''}`;
		if (entry.resource) {
			reset(template.icon, $(`span.volt-run-popup-file-icon`));
			(template.icon.firstChild as HTMLElement).classList.add(...getIconClasses(this.modelService, this.languageService, entry.resource, FileKind.FILE));
		} else {
			const icon = renderIcon(entry.icon ?? Codicon.play);
			icon.classList.toggle('codicon-modifier-spin', entry.icon?.id === Codicon.loading.id);
			reset(template.icon, icon);
		}
		template.label.set(entry.label, highlights(entry.label, query));
		// `lint` that runs `cargo lint` says so; a name that is its own command does not repeat it.
		template.detail.textContent = entry.detail && entry.detail !== entry.label ? entry.detail : '';
		template.meta.textContent = entry.meta ?? (query ? entry.source ?? '' : '');
		template.count.textContent = entry.count === undefined ? '' : String(entry.count);
		setAgentTooltip(template.detail, template.detail.textContent);
		reset(template.actions);
		for (const action of entry.actions ?? []) {
			const button = append(template.actions, $('span.volt-run-popup-action'));
			button.setAttribute('role', 'button');
			button.setAttribute('aria-label', action.label);
			button.appendChild(renderIcon(action.icon));
			setAgentTooltip(button, action.label);
			// The row under it neither takes the press nor runs.
			for (const type of ['mousedown', 'pointerdown', 'dblclick']) {
				template.element.add(addDisposableListener(button, type, e => EventHelper.stop(e, true)));
			}
			template.element.add(addDisposableListener(button, 'click', e => {
				EventHelper.stop(e, true);
				this.onAction(action);
			}));
		}
	}

	disposeElement(_node: ITreeNode<IRunPopupEntry, void>, _index: number, template: IRunEntryTemplate): void {
		template.element.clear();
	}

	disposeTemplate(template: IRunEntryTemplate): void {
		template.store.dispose();
	}
}

/** Where the search's words are in a name, in order and not overlapping. */
function highlights(label: string, query: string): IMatch[] {
	const lower = label.toLowerCase();
	const matches: IMatch[] = [];
	for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
		const start = lower.indexOf(word);
		if (start >= 0 && !matches.some(match => start < match.end && start + word.length > match.start)) {
			matches.push({ start, end: start + word.length });
		}
	}
	return matches.sort((a, b) => a.start - b.start);
}
