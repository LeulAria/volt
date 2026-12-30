/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, Dimension, isHTMLElement } from '../../../../../base/browser/dom.js';
import { IIdentityProvider, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ICompressedTreeElement, ICompressedTreeNode } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { ICompressibleTreeRenderer } from '../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeNode } from '../../../../../base/browser/ui/tree/tree.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, dirname, isAbsolute } from '../../../../../base/common/path.js';
import { dirname as parentUri, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchCompressibleObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IResourceLabel, ResourceLabels } from '../../../../browser/labels.js';
import { isPagePath } from '../artifacts/agentPageActions.js';
import { ITurnFileChange } from '../chrome/agentTimeline.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { formatChangeStats } from '../../common/fileChangePreviewModel.js';

type TurnFolderElement = { readonly type: 'folder'; readonly uri: URI; readonly name: string };
type TurnFileElement = { readonly type: 'file'; readonly uri: URI; readonly file: ITurnFileChange };
type TurnFilesElement = TurnFolderElement | TurnFileElement;

const ROW_HEIGHT = 26;

const identityProvider: IIdentityProvider<TurnFilesElement> = {
	getId: element => `${element.type}:${element.uri.toString()}`,
};

class TurnFilesDelegate implements IListVirtualDelegate<TurnFilesElement> {
	getHeight(): number {
		return ROW_HEIGHT;
	}

	getTemplateId(): string {
		return TurnFilesRenderer.ID;
	}
}

interface ITurnFilesTemplate {
	readonly label: IResourceLabel;
	readonly stats: HTMLElement;
	readonly add: HTMLElement;
	readonly del: HTMLElement;
	/** A web page's Play, shown on hover. */
	readonly play: HTMLButtonElement;
	path: string | undefined;
}

const NO_HOVER: IHoverDelegate = { showHover: () => undefined, delay: 0 };

/** The searchable class lets find-in-chat match file and folder names. */
const LABEL_CLASSES = ['volt-agent-searchable'];

class TurnFilesRenderer implements ICompressibleTreeRenderer<TurnFilesElement, void, ITurnFilesTemplate> {
	static readonly ID = 'agentTurnFile';
	readonly templateId = TurnFilesRenderer.ID;

	constructor(private readonly labels: ResourceLabels, private readonly onPlay: ((path: string) => void) | undefined) { }

	renderTemplate(container: HTMLElement): ITurnFilesTemplate {
		const row = append(container, $('.volt-agent-turn-files-row'));
		// No hover on the name: the label would show the full path over the rows below (it is a right-click away, Copy Path).
		const label = this.labels.create(row, { supportHighlights: false, hoverDelegate: NO_HOVER });
		const play = append(row, $('button.volt-agent-turn-files-play')) as HTMLButtonElement;
		play.type = 'button';
		play.appendChild(renderIcon(Codicon.play));
		const playLabel = localize('voltAgent.turnFiles.play', "Play");
		play.setAttribute('aria-label', playLabel);
		setAgentTooltip(play, playLabel);
		const stats = append(row, $('span.volt-agent-turn-files-stats'));
		const add = append(stats, $('span.add'));
		const del = append(stats, $('span.del'));
		const template: ITurnFilesTemplate = { label, stats, add, del, play, path: undefined };
		// The row opens the diff; Play runs the page instead.
		for (const type of ['mousedown', 'dblclick']) {
			play.addEventListener(type, e => e.stopPropagation());
		}
		play.addEventListener('click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (template.path) {
				this.onPlay?.(template.path);
			}
		});
		return template;
	}

	renderElement(node: ITreeNode<TurnFilesElement, void>, _index: number, template: ITurnFilesTemplate): void {
		const element = node.element;
		if (element.type === 'folder') {
			this.renderFolder(template, element.uri, element.name);
			return;
		}
		const file = element.file;
		template.label.setResource({ resource: element.uri, name: basename(file.path) }, {
			fileKind: FileKind.FILE,
			extraClasses: LABEL_CLASSES,
		});
		template.path = file.path;
		template.play.hidden = !this.onPlay || !isPagePath(file.path) || file.verb === 'Deleted';
		const stats = formatChangeStats(file.additions, file.deletions);
		template.add.textContent = stats.added ?? '';
		template.add.hidden = !stats.added;
		template.del.textContent = stats.removed ?? '';
		template.del.hidden = !stats.removed;
		template.stats.hidden = false;
	}

	/** A folder chain with one subfolder each ("src/vs") shares one row, as in the SCM tree. */
	renderCompressedElements(node: ITreeNode<ICompressedTreeNode<TurnFilesElement>, void>, _index: number, template: ITurnFilesTemplate): void {
		const elements = node.element.elements;
		const last = elements[elements.length - 1];
		this.renderFolder(template, last.uri, elements.map(element => element.type === 'folder' ? element.name : basename(element.file.path)));
	}

	private renderFolder(template: ITurnFilesTemplate, uri: URI, name: string | string[]): void {
		template.label.setResource({ resource: uri, name }, {
			fileKind: FileKind.FOLDER,
			separator: '/',
			extraClasses: LABEL_CLASSES,
		});
		template.stats.hidden = true;
		template.play.hidden = true;
		template.path = undefined;
	}

	disposeTemplate(template: ITurnFilesTemplate): void {
		template.label.dispose();
	}
}

class TurnFilesAccessibilityProvider implements IListAccessibilityProvider<TurnFilesElement> {
	getWidgetAriaLabel(): string {
		return localize('voltAgent.turnFiles.aria', "Files Changed");
	}

	getAriaLabel(element: TurnFilesElement): string {
		if (element.type === 'folder') {
			return element.name;
		}
		const file = element.file;
		return localize('voltAgent.turnFiles.fileAria', "{0}, {1}, {2} added, {3} removed", basename(file.path), file.verb.toLowerCase(), file.additions, file.deletions);
	}
}

/** The row a context menu was opened on. */
export type ITurnFilesMenuTarget = { readonly kind: 'file'; readonly path: string } | { readonly kind: 'folder'; readonly uri: URI };

/** The rows `elements` take once folder chains are compressed, as the tree's own model compresses them. */
export function countTurnFilesRows<T>(elements: Iterable<ICompressedTreeElement<T>>): number {
	let rows = 0;
	for (let element of elements) {
		rows++;
		let children = [...element.children ?? []];
		while (children.length === 1 && !children[0].incompressible) {
			element = children[0];
			children = [...element.children ?? []];
		}
		rows += countTurnFilesRows(children);
	}
	return rows;
}

/**
 * The rows of the end-of-turn "N Files Changed" card: a workbench tree (twisties, indent guides, icon theme,
 * keyboard navigation) sized to its content so the transcript, not the card, scrolls.
 *
 * The tree is built when the card is first laid out. A chat has one card per finished turn, nearly all of
 * them off screen, and until then a card is an empty box of the height its rows will take. The resize
 * observer says when: it stays quiet for exchanges skipped by `content-visibility` and for a folded card,
 * and runs before the frame is painted, so a card never shows without its rows.
 */
export class AgentTurnFilesTree extends Disposable {

	private tree: WorkbenchCompressibleObjectTree<TurnFilesElement> | undefined;
	private elements: ICompressedTreeElement<TurnFilesElement>[] = [];
	private lastWidth = 0;
	private lastHeight = 0;

	constructor(
		private readonly container: HTMLElement,
		private readonly labels: ResourceLabels,
		private readonly onOpen: (path: string) => void,
		private readonly onContextMenu: (target: ITurnFilesMenuTarget, at: { readonly x: number; readonly y: number }) => void,
		private readonly onPlay: ((path: string) => void) | undefined,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
	) {
		super();
		const observer = new ResizeObserver(entries => {
			// The observed size, not the element's: reading that after another card drew its rows lays the page out again.
			const width = Math.round(entries.at(-1)?.borderBoxSize[0]?.inlineSize ?? 0);
			if (width > 0) {
				this.show(width);
			}
		});
		observer.observe(container);
		this._register(toDisposable(() => observer.disconnect()));
	}

	/** Builds the rows of a card inside `root` that has not been on screen yet: find-in-chat reads the names from the page. */
	drawIn(root: HTMLElement): void {
		if (!this.tree && root.contains(this.container)) {
			this.show(this.container.clientWidth);
		}
	}

	private show(width: number): void {
		if (width <= 0) {
			return;
		}
		if (!this.tree) {
			this.tree = this.createTree();
			this.tree.setChildren(null, this.elements);
		}
		this.layout(width);
	}

	private createTree(): WorkbenchCompressibleObjectTree<TurnFilesElement> {
		const tree = this._register(this.instantiationService.createInstance(
			WorkbenchCompressibleObjectTree<TurnFilesElement>,
			'AgentTurnFiles',
			this.container,
			new TurnFilesDelegate(),
			[new TurnFilesRenderer(this.labels, this.onPlay)],
			{
				accessibilityProvider: new TurnFilesAccessibilityProvider(),
				keyboardNavigationLabelProvider: {
					getKeyboardNavigationLabel: element => element.type === 'folder' ? element.name : basename(element.file.path),
					getCompressedNodeKeyboardNavigationLabel: elements => elements.map(element => element.type === 'folder' ? element.name : basename(element.file.path)).join('/'),
				},
				identityProvider,
				compressionEnabled: true,
				multipleSelectionSupport: false,
				horizontalScrolling: false,
				setRowLineHeight: false,
				hideTwistiesOfChildlessElements: true,
				renderIndentGuides: RenderIndentGuides.Always,
				// The card is as tall as its rows: wheel events belong to the transcript.
				alwaysConsumeMouseWheel: false,
				paddingBottom: 0,
				// Laid out right after: without this the list measures the container, and with it the page.
				initialSize: new Dimension(0, 0),
			}
		));
		this._register(tree.onDidOpen(e => {
			if (e.element?.type === 'file') {
				this.onOpen(e.element.file.path);
			}
		}));
		this._register(tree.onContextMenu(e => {
			const node = e.element;
			if (!node) {
				return;
			}
			e.browserEvent.preventDefault();
			e.browserEvent.stopPropagation();
			// The keyboard's menu key hands over the row, the mouse its position.
			const row = isHTMLElement(e.anchor) ? e.anchor.getBoundingClientRect() : undefined;
			const at = isHTMLElement(e.anchor) ? { x: row!.left + 24, y: row!.bottom } : { x: e.anchor.posx, y: e.anchor.posy };
			this.onContextMenu(node.type === 'file' ? { kind: 'file', path: node.file.path } : { kind: 'folder', uri: node.uri }, at);
		}));
		// Opening a file moves focus to its editor; the card should not keep a selected row behind.
		this._register(tree.onDidBlur(() => tree.setSelection([])));
		this._register(tree.onDidChangeContentHeight(() => this.layout(this.lastWidth)));
		return tree;
	}

	setFiles(files: readonly ITurnFileChange[], asTree: boolean): void {
		const elements = asTree
			? this.buildTree(files)
			: files.map(file => ({ element: { type: 'file' as const, uri: this.fileUri(file.path), file }, incompressible: true }));
		// A tree with no folders has no twisties to line up with: drop the gutter as in list view.
		this.container.classList.toggle('flat', elements.every(e => e.element.type === 'file'));
		this.elements = elements;
		if (!this.tree) {
			this.container.style.height = `${countTurnFilesRows(elements) * ROW_HEIGHT}px`;
			return;
		}
		this.tree.setChildren(null, elements);
		this.layout(this.lastWidth);
	}

	private layout(width: number): void {
		if (!this.tree || width <= 0) {
			return;
		}
		const height = this.tree.contentHeight;
		if (width === this.lastWidth && height === this.lastHeight) {
			return;
		}
		this.lastWidth = width;
		this.lastHeight = height;
		this.container.style.height = `${height}px`;
		this.tree.layout(height, width);
	}

	private buildTree(files: readonly ITurnFileChange[]): ICompressedTreeElement<TurnFilesElement>[] {
		interface Folder { readonly uri?: URI; readonly folders: Map<string, Folder>; readonly files: ITurnFileChange[] }
		const root: Folder = { folders: new Map(), files: [] };
		for (const file of files) {
			const segments = this.fileFolders(file.path);
			let uri = this.fileUri(file.path);
			const uris = segments.map(() => (uri = parentUri(uri))).reverse();
			let folder = root;
			segments.forEach((segment, index) => {
				let child = folder.folders.get(segment);
				if (!child) {
					child = { uri: uris[index], folders: new Map(), files: [] };
					folder.folders.set(segment, child);
				}
				folder = child;
			});
			folder.files.push(file);
		}
		const toElements = (folder: Folder): ICompressedTreeElement<TurnFilesElement>[] => [
			...[...folder.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => ({
				element: { type: 'folder' as const, uri: child.uri!, name },
				collapsible: true,
				children: toElements(child),
			})),
			...[...folder.files].sort((a, b) => basename(a.path).localeCompare(basename(b.path))).map(file => ({
				element: { type: 'file' as const, uri: this.fileUri(file.path), file },
				// A folder holding one file keeps its own row.
				incompressible: true,
			})),
		];
		return toElements(root);
	}

	private fileUri(path: string): URI {
		if (isAbsolute(path)) {
			return URI.file(path);
		}
		const folder = this.workspaceContextService.getWorkspace().folders[0];
		return folder ? joinPath(folder.uri, path) : URI.file(`/${path}`);
	}

	/** Folder names from the workspace root down to the file; outside the workspace, from the filesystem root. */
	private fileFolders(path: string): string[] {
		let dir = dirname(path);
		if (isAbsolute(path)) {
			for (const folder of this.workspaceContextService.getWorkspace().folders) {
				const rootPath = folder.uri.fsPath;
				if (dir === rootPath) {
					return [];
				}
				if (dir.startsWith(rootPath + '/')) {
					dir = dir.slice(rootPath.length + 1);
					break;
				}
			}
		}
		return dir === '.' ? [] : dir.split('/').filter(Boolean);
	}
}
