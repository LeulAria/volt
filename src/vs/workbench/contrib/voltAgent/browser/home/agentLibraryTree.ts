/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IObjectTreeElement, ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { toAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { artifactKindIcon } from '../artifacts/agentArtifactInput.js';
import { CONNECT_CHANNEL_COMMAND_ID } from '../channels/channelModel.js';
import { createCustomizationKindIcon } from '../chrome/agentModeIcons.js';
import { setAgentTooltip, setAgentTruncationTooltip } from '../chrome/agentTooltip.js';
import { NEW_AGENT_COMMAND_ID, OPEN_AGENT_COMMAND_ID, OPEN_AGENT_CUSTOMIZE_COMMAND_ID } from '../editor/agentEditorInput.js';
import { IVoltMenuHandle, showVoltMenu } from '../ui/menu/voltMenu.js';
import { showAgentHomeWelcome } from './agentHomeWelcome.js';
import { ILibraryItem, ILibraryTreeNode, isLibraryEmpty, LIBRARY_HEADINGS, LIBRARY_PAGE_SIZE, LibraryHeading, LibraryKind, libraryNodeAriaLabel, libraryNodeDetail, libraryNodeId, libraryNodeLabel, LibraryNode, librarySourcesToLoad, libraryTree } from './agentLibraryModel.js';
import { AgentLibrarySources } from './agentLibrarySources.js';

/** How the user left the tree, kept by the sidebar while another section shows. */
export interface IAgentLibraryViewState {
	/** Ids of the unfolded rows ({@link libraryNodeId}). */
	readonly opened: Set<string>;
	readonly limits: Map<LibraryKind, number>;
}

export function newLibraryViewState(): IAgentLibraryViewState {
	return { opened: new Set([libraryNodeId({ type: 'heading', heading: 'made' })]), limits: new Map() };
}

function kindIcon(kind: LibraryKind): Element {
	switch (kind) {
		case 'artifact': return renderIcon(Codicon.files);
		case 'design': return renderIcon(Codicon.symbolColor);
		case 'board': return renderIcon(Codicon.notebook);
		case 'note': return renderIcon(Codicon.note);
		case 'chatApp': return renderIcon(Codicon.commentDiscussion);
		default: return createCustomizationKindIcon(kind);
	}
}

function nodeIcon(node: LibraryNode): Element | undefined {
	switch (node.type) {
		case 'kind': return kindIcon(node.kind);
		case 'item': return node.item.artifact ? renderIcon(artifactKindIcon(node.item.artifact)) : kindIcon(node.item.kind);
		case 'connectChatApp': return renderIcon(Codicon.add);
		case 'loading': return renderIcon(ThemeIcon.modify(Codicon.loading, 'spin'));
		case 'error': return renderIcon(Codicon.warning);
		default: return undefined;
	}
}

interface ILibraryRowTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly name: HTMLElement;
	readonly state: HTMLElement;
	readonly actions: ActionBar;
}

class LibraryRowRenderer implements ITreeRenderer<LibraryNode, void, ILibraryRowTemplate> {

	static readonly ID = 'library';
	readonly templateId = LibraryRowRenderer.ID;

	constructor(private readonly openChat: (item: ILibraryItem) => void) { }

	renderTemplate(container: HTMLElement): ILibraryRowTemplate {
		const row = append(container, $('.volt-agent-home-section-row.volt-agent-library-row'));
		return {
			row,
			icon: append(row, $('span.icon')),
			name: append(row, $('span.name')),
			state: append(row, $('span.state')),
			actions: new ActionBar(append(row, $('.volt-agent-library-actions'))),
		};
	}

	renderElement(element: ITreeNode<LibraryNode, void>, _index: number, template: ILibraryRowTemplate): void {
		const node = element.element;
		const chat = node.type === 'item' ? node.item.chat : undefined;
		template.row.classList.toggle('group', node.type === 'heading' || node.type === 'kind');
		template.row.classList.toggle('item', node.type === 'item');
		template.row.classList.toggle('quiet', node.type === 'loading' || node.type === 'empty' || node.type === 'more');
		template.row.classList.toggle('has-chat', !!chat);
		const icon = nodeIcon(node);
		template.icon.replaceChildren(...(icon ? [icon] : []));
		const label = libraryNodeLabel(node);
		const detail = libraryNodeDetail(node);
		template.name.textContent = label;
		template.state.textContent = detail;
		// Only what is cut off is said again; a heading never is.
		if (node.type === 'heading') {
			setAgentTooltip(template.name, undefined);
		} else {
			setAgentTruncationTooltip(template.name, label);
		}
		setAgentTruncationTooltip(template.state, detail);
		template.actions.clear();
		if (node.type === 'item' && chat) {
			template.actions.push(toAction({
				id: 'voltAgent.library.openChat',
				label: localize('voltAgent.library.openChat', "Open Chat"),
				class: ThemeIcon.asClassName(Codicon.commentDiscussion),
				run: () => this.openChat(node.item),
			}), { icon: true, label: false });
		}
	}

	disposeTemplate(template: ILibraryRowTemplate): void {
		template.actions.dispose();
	}
}

/**
 * The Library in the agent sidebar: what was made here (with its project and chat), what the agents
 * know, and what is connected. The rows are decided in agentLibraryModel.ts and read by agentLibrarySources.ts.
 * Styles: agentHomePane.css.
 */
export class AgentLibraryTree extends Disposable {

	private readonly host: HTMLElement;
	private readonly tree: WorkbenchObjectTree<LibraryNode, void>;
	private readonly sources: AgentLibrarySources;
	private readonly welcome = this._register(new MutableDisposable<IDisposable>());
	private readonly menu = this._register(new MutableDisposable<IVoltMenuHandle>());

	constructor(
		private readonly parent: HTMLElement,
		private readonly viewState: IAgentLibraryViewState,
		openFile: (resource: URI) => unknown,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.sources = this._register(instantiationService.createInstance(AgentLibrarySources, openFile));
		this.host = append(parent, $('.volt-agent-home-section-list'));
		this.tree = this._register(instantiationService.createInstance(WorkbenchObjectTree<LibraryNode, void>, 'VoltAgentHomeLibrary', this.host, { getHeight: () => 28, getTemplateId: () => LibraryRowRenderer.ID }, [new LibraryRowRenderer(item => this.openChat(item))], {
			identityProvider: { getId: libraryNodeId },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: libraryNodeLabel },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getAriaLabel: libraryNodeAriaLabel,
				getWidgetAriaLabel: () => localize('voltAgent.library.aria', "Library"),
			},
		}));
		this._register(this.tree.onDidOpen(e => e.element && this.open(e.element, !!e.editorOptions.preserveFocus)));
		this._register(this.tree.onContextMenu(e => {
			const item = e.element?.type === 'item' ? e.element.item : undefined;
			if (!item) {
				return;
			}
			const target = e.browserEvent.target;
			const row = isHTMLElement(target) ? target.closest<HTMLElement>('.monaco-list-row') : null;
			this.menu.value = showVoltMenu<'open' | 'chat'>(this.contextViewService, {
				anchor: row ?? this.host.querySelector<HTMLElement>('.monaco-list-row.focused') ?? this.host,
				ariaLabel: item.label,
				sections: [{
					id: 'main',
					items: [
						{ id: 'open', label: localize('voltAgent.library.open', "Open"), icon: Codicon.goToFile, data: 'open' },
						...(item.chat ? [{ id: 'chat', label: localize('voltAgent.library.openChat', "Open Chat"), icon: Codicon.commentDiscussion, data: 'chat' as const }] : []),
					],
				}],
				onPick: picked => picked.data === 'chat' ? this.openChat(item) : void item.open(false),
			});
		}));
		this._register(this.tree.onDidChangeCollapseState(e => {
			const node = e.node.element;
			if (node?.type !== 'heading' && node?.type !== 'kind') {
				return;
			}
			const id = libraryNodeId(node);
			if (e.node.collapsed) {
				this.viewState.opened.delete(id);
			} else if (!this.viewState.opened.has(id)) {
				this.viewState.opened.add(id);
				this.loadOpen();
			}
		}));
		this._register(this.sources.onDidChange(() => {
			this.render();
			this.loadOpen();
		}));
		this.render();
		this.loadOpen();
	}

	layout(height: number, width: number): void {
		this.tree.layout(height, width);
	}

	private loadOpen(): void {
		const open = new Set<LibraryHeading>(LIBRARY_HEADINGS.filter(heading => this.viewState.opened.has(libraryNodeId({ type: 'heading', heading }))));
		for (const source of librarySourcesToLoad(open, this.sources.all)) {
			// Starting one read reports a change, which comes back here and starts the next.
			if (this.sources.all[source].status === 'idle') {
				void this.sources.load(source);
			}
		}
	}

	private render(): void {
		const empty = isLibraryEmpty(this.sources.all);
		this.host.classList.toggle('hidden', empty);
		if (empty) {
			this.welcome.value ??= showAgentHomeWelcome(this.parent,
				localize('voltAgent.library.welcome', "What your agents make, what they know and what you connect is listed here."),
				{ label: localize('voltAgent.library.newChat', "New Chat"), commandId: NEW_AGENT_COMMAND_ID },
				{ label: localize('voltAgent.library.browse', "Browse Skills & Plugins"), commandId: OPEN_AGENT_CUSTOMIZE_COMMAND_ID },
				this.instantiationService, this.commandService);
			return;
		}
		this.welcome.clear();
		const element = (row: ILibraryTreeNode): IObjectTreeElement<LibraryNode> => ({
			element: row.node,
			...(row.children ? { collapsible: true, collapsed: !this.viewState.opened.has(libraryNodeId(row.node)), children: row.children.map(element) } : {}),
		});
		this.tree.setChildren(null, libraryTree({
			sources: this.sources.all,
			limits: this.viewState.limits,
			canConnectChatApp: this.sources.canConnectChatApp,
			showLoading: this.sources.slow,
		}).map(element));
	}

	private open(node: LibraryNode, preserveFocus: boolean): void {
		switch (node.type) {
			case 'item': void node.item.open(preserveFocus); return;
			case 'more':
				this.viewState.limits.set(node.kind, (this.viewState.limits.get(node.kind) ?? LIBRARY_PAGE_SIZE) + LIBRARY_PAGE_SIZE);
				this.render();
				return;
			case 'connectChatApp': void this.commandService.executeCommand(CONNECT_CHANNEL_COMMAND_ID); return;
			case 'error': void this.sources.load(node.source); return;
		}
	}

	private openChat(item: ILibraryItem): void {
		if (item.chat) {
			void this.commandService.executeCommand(OPEN_AGENT_COMMAND_ID, item.chat.id);
		}
	}
}
