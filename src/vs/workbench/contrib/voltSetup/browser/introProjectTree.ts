/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../base/browser/dom.js';
import { IconLabel } from '../../../../base/browser/ui/iconLabel/iconLabel.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { TriStateCheckbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IVoltAgentSession, VoltAgentSessionSource } from '../../../../platform/voltEditorImport/common/agentSessions.js';
import { createImportSourceIcon } from '../../voltAgent/browser/home/agentImportSource.js';
import { createVoltDropdown } from '../../voltAgent/browser/ui/dropdown/voltDropdown.js';
import { CheckState, filterProjects, IImportProject, importedChatId, importLifecycle, ImportSelection, importSources, lifecycleLabel, sourceLabel } from './chatImport.js';

const ROW_HEIGHT = 28;
const VISIBLE_ROWS = 12;

type IIntroNode =
	| { readonly kind: 'project'; readonly project: IImportProject }
	| { readonly kind: 'source'; readonly source: VoltAgentSessionSource; readonly chats: readonly IVoltAgentSession[] }
	/** `project`: named on the row where chats are listed by app. */
	| { readonly kind: 'chat'; readonly chat: IVoltAgentSession; readonly project?: string };

interface IIntroRow {
	readonly checkbox: TriStateCheckbox;
	readonly icon: HTMLElement;
	readonly label: IconLabel;
	readonly tail: HTMLElement;
	readonly store: DisposableStore;
	node?: IIntroNode;
}

/** How the list is shown. Kept by its owner, and written here. */
export interface IIntroImportView {
	/** Projects with their chats, or chats by the app they are from. */
	by: 'projects' | 'chats';
	source: VoltAgentSessionSource | 'all';
	query: string;
	readonly expanded: Set<string>;
}

export interface IIntroProjectTreeOptions {
	readonly projects: readonly IImportProject[];
	readonly selection: ImportSelection;
	readonly view: IIntroImportView;
	readonly autoSettleDays: number;
	readonly isAdded: (path: string) => boolean;
	readonly shortPath: (path: string) => string;
	readonly onDidChange: () => void;
}

/** A round speech bubble with its tail at the bottom left, drawn in the text colour. */
function chatBubbleIcon(document: Document): SVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '16');
	svg.setAttribute('height', '16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', 'M12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 14.663 3.04094 17.0829 4.73812 18.875L2.72681 21.1705C2.44361 21.4937 2.67314 22 3.10288 22H12Z');
	path.setAttribute('stroke', 'currentColor');
	path.setAttribute('stroke-width', '1.5');
	path.setAttribute('stroke-linecap', 'round');
	path.setAttribute('stroke-linejoin', 'round');
	svg.appendChild(path);
	return svg;
}

export function chatCount(count: number): string {
	return count === 1 ? localize('voltIntro.oneChat', "1 chat") : localize('voltIntro.manyChats', "{0} chats", count);
}

function nodeId(node: IIntroNode): string {
	return node.kind === 'project' ? node.project.path : node.kind === 'source' ? `source:${node.source}` : importedChatId(node.chat);
}

/** What can be imported: by project, or by the app the chats are from, with a filter on top. */
export class IntroProjectTree extends Disposable {

	private readonly tree: WorkbenchObjectTree<IIntroNode, void>;
	private readonly empty: HTMLElement;
	/** The filter opens and closes rows by itself; only the user's own clicks are remembered. */
	private filling = false;

	constructor(
		parent: HTMLElement,
		private readonly options: IIntroProjectTreeOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextViewService contextViewService: IContextViewService,
	) {
		super();
		const card = append(parent, $('.volt-intro-import'));
		this.renderFilter(append(card, $('.volt-intro-filter')), contextViewService);
		const host = append(card, $('.volt-intro-folders'));
		this.empty = append(card, $('.volt-intro-no-match'));
		this.empty.textContent = localize('voltIntro.noMatch', "Nothing matches this filter.");
		this.tree = this._register(instantiationService.createInstance(WorkbenchObjectTree<IIntroNode, void>, 'voltIntroFolders', host,
			{ getHeight: () => ROW_HEIGHT, getTemplateId: () => 'row' }, [this.renderer()], {
			identityProvider: { getId: nodeId },
			multipleSelectionSupport: false,
			openOnSingleClick: true,
			expandOnlyOnTwistieClick: true,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltIntro.importList', "Projects and chats to import"),
				getAriaLabel: node => this.ariaLabel(node),
			},
		}));
		const layout = () => {
			const height = Math.min(this.tree.contentHeight, VISIBLE_ROWS * ROW_HEIGHT);
			host.style.height = `${height}px`;
			this.tree.layout(height, host.clientWidth);
		};
		this._register(this.tree.onDidChangeContentHeight(layout));
		this.fill();
		layout();
		const observer = new ResizeObserver(layout);
		observer.observe(host);
		this._register(toDisposable(() => observer.disconnect()));
		this._register(this.tree.onDidChangeCollapseState(({ node }) => {
			if (!this.filling && node.element && node.element.kind !== 'chat') {
				options.view.expanded[node.collapsed ? 'delete' : 'add'](nodeId(node.element));
			}
		}));
		this._register(this.tree.onDidOpen(({ element, browserEvent }) => {
			// A click on the checkbox itself is its own event.
			const target = browserEvent?.target;
			if (element && !(isHTMLElement(target) && target.closest('.monaco-checkbox'))) {
				this.toggle(element);
			}
		}));
	}

	private renderFilter(bar: HTMLElement, contextViewService: IContextViewService): void {
		const { view, projects } = this.options;
		const store = this._register(new DisposableStore());
		const search = append(bar, $('.volt-intro-search'));
		search.appendChild(renderIcon(Codicon.search));
		const input = store.add(new InputBox(search, contextViewService, {
			placeholder: localize('voltIntro.filter', "Filter projects and chats"),
			ariaLabel: localize('voltIntro.filter', "Filter projects and chats"),
			inputBoxStyles: { ...defaultInputBoxStyles, inputBackground: 'transparent', inputBorder: undefined },
		}));
		input.value = view.query;
		store.add(input.onDidChange(value => {
			view.query = value;
			this.fill();
		}));
		createVoltDropdown(bar, contextViewService, {
			options: [
				{ id: 'projects', label: localize('voltIntro.byProject', "Projects"), icon: Codicon.folder },
				{ id: 'chats', label: localize('voltIntro.byApp', "Chats by app"), icon: () => chatBubbleIcon(bar.ownerDocument) },
			],
			value: view.by,
			ariaLabel: localize('voltIntro.groupAria', "Show"),
			onChange: by => {
				view.by = by;
				this.fill();
			},
			align: 'right',
		}, store);
		const sources = importSources(projects);
		if (view.source !== 'all' && !sources.some(group => group.source === view.source)) {
			view.source = 'all';
		}
		if (sources.length > 1) {
			createVoltDropdown<VoltAgentSessionSource | 'all'>(bar, contextViewService, {
				options: [
					{ id: 'all', label: localize('voltIntro.allApps', "All apps"), icon: Codicon.filter },
					...sources.map(group => ({ id: group.source, label: sourceLabel(group.source), description: chatCount(group.chats.length), icon: () => createImportSourceIcon(group.source, 15) })),
				],
				value: view.source,
				ariaLabel: localize('voltIntro.appAria', "App"),
				onChange: source => {
					view.source = source;
					this.fill();
				},
				align: 'right',
				searchFrom: 12,
			}, store);
		}
	}

	/** Lists what the filter leaves. A search opens the rows it found something in. */
	private fill(): void {
		const { view, projects } = this.options;
		const shown = filterProjects(projects, view);
		const searching = !!view.query.trim();
		const row = (element: IIntroNode, chats: readonly IVoltAgentSession[], names?: ReadonlyMap<string, string>): IObjectTreeElement<IIntroNode> => ({
			element,
			collapsible: chats.length > 0,
			collapsed: !searching && !view.expanded.has(nodeId(element)),
			children: chats.map(chat => ({ element: { kind: 'chat', chat, ...(names ? { project: names.get(chat.folder) } : {}) } })),
		});
		const names = new Map(shown.map(project => [project.path, project.name]));
		const rows = view.by === 'chats'
			? importSources(shown).map(group => row({ kind: 'source', ...group }, group.chats, names))
			: shown.map(project => row({ kind: 'project', project }, project.chats));
		this.filling = true;
		try {
			this.tree.setChildren(null, rows);
		} finally {
			this.filling = false;
		}
		this.empty.hidden = rows.length > 0;
	}

	private toggle(node: IIntroNode): void {
		const { selection } = this.options;
		const on = this.state(node) !== 'on';
		switch (node.kind) {
			case 'chat': selection.setChats([node.chat], on); break;
			case 'source': selection.setChats(node.chats, on); break;
			case 'project':
				if (!node.project.chats.length && this.options.isAdded(node.project.path)) {
					return;
				}
				selection.setProject(node.project, on);
				break;
		}
		this.tree.rerender();
		this.options.onDidChange();
	}

	private state(node: IIntroNode): CheckState {
		const { selection } = this.options;
		return node.kind === 'project' ? selection.projectState(node.project) : selection.chatsState(node.kind === 'source' ? node.chats : [node.chat]);
	}

	private ariaLabel(node: IIntroNode): string {
		const name = node.kind === 'chat' ? localize('voltIntro.chatAria', "{0}, {1}", node.chat.title, sourceLabel(node.chat.source))
			: node.kind === 'source' ? localize('voltIntro.projectAria', "{0}, {1}", sourceLabel(node.source), chatCount(node.chats.length))
				: node.project.chats.length ? localize('voltIntro.projectAria', "{0}, {1}", node.project.path, chatCount(node.project.chats.length)) : node.project.path;
		const state = this.state(node);
		return node.kind === 'project' && !node.project.chats.length && this.options.isAdded(node.project.path) ? localize('voltIntro.alreadyAdded', "{0}, already in Volt", name)
			: state === 'on' ? localize('voltIntro.selected', "{0}, selected for import", name)
				: state === 'mixed' ? localize('voltIntro.partlySelected', "{0}, partly selected for import", name) : name;
	}

	private renderer(): ITreeRenderer<IIntroNode, void, IIntroRow> {
		return {
			templateId: 'row',
			renderTemplate: container => {
				const store = new DisposableStore();
				const row = append(container, $('.volt-intro-folder'));
				const checkbox = store.add(new TriStateCheckbox('', false, defaultCheckboxStyles));
				// The tree has the keyboard: Enter ticks the focused row.
				checkbox.domNode.tabIndex = -1;
				row.appendChild(checkbox.domNode);
				const template: IIntroRow = {
					checkbox,
					icon: append(row, $('span.icon')),
					label: store.add(new IconLabel(row)),
					tail: append(row, $('span.tail')),
					store,
				};
				store.add(checkbox.onChange(() => template.node && this.toggle(template.node)));
				return template;
			},
			renderElement: ({ element }: ITreeNode<IIntroNode, void>, _index, template) => {
				template.node = element;
				const { checkbox, icon, label, tail } = template;
				const state = this.state(element);
				checkbox.checked = state === 'mixed' ? 'mixed' : state === 'on';
				checkbox.domNode.dataset.state = state;
				const added = element.kind === 'project' && !element.project.chats.length && this.options.isAdded(element.project.path);
				if (added) {
					checkbox.disable();
				} else {
					checkbox.enable();
				}
				tail.replaceChildren();
				switch (element.kind) {
					case 'chat': {
						const { chat, project } = element;
						icon.replaceChildren(createImportSourceIcon(chat.source));
						label.setLabel(chat.title, project);
						const shelf = lifecycleLabel(importLifecycle(chat, Date.now(), this.options.autoSettleDays));
						if (shelf) {
							append(tail, $('span.shelf')).textContent = shelf;
						}
						append(tail, $('span')).textContent = fromNow(chat.updatedAt, true);
						break;
					}
					case 'source':
						icon.replaceChildren(createImportSourceIcon(element.source, 15));
						label.setLabel(sourceLabel(element.source));
						append(tail, $('span')).textContent = chatCount(element.chats.length);
						break;
					case 'project': {
						const { project } = element;
						icon.replaceChildren(renderIcon(project.gitRepo ? Codicon.repo : Codicon.folder));
						label.setLabel(project.name, this.options.shortPath(project.path));
						tail.replaceChildren(...[...new Set(project.chats.map(chat => chat.source))].map(source => createImportSourceIcon(source, 13)));
						if (project.chats.length || added) {
							append(tail, $('span')).textContent = added ? localize('voltIntro.inVolt', "In Volt") : chatCount(project.chats.length);
						}
						break;
					}
				}
			},
			disposeTemplate: template => template.store.dispose(),
		};
	}
}
