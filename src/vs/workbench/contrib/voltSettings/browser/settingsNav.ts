/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { RenderIndentGuides } from '../../../../base/browser/ui/tree/abstractTree.js';
import { setVoltSegment, VOLT_SEGMENT_LIST_CLASS } from '../../../../base/browser/ui/voltMobile/voltSegment.js';
import { segmentPositionsById, segmentRowHeight, VoltSegmentPosition } from '../../../../base/browser/ui/voltMobile/voltSegmentModel.js';
import { isVoltCompact } from '../../../../base/browser/ui/voltMobile/voltViewport.js';
import { ITreeElement, ITreeNode, ITreeRenderer } from '../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';

export interface ISettingsNavNode {
	/** A section id, or a group's own id for rows that only fold (Extensions). */
	readonly id: string;
	readonly label: string;
	readonly icon?: ThemeIcon | (() => Element | undefined);
	/** A title between groups; not a page. */
	readonly heading?: boolean;
	/** Folds and unfolds on click instead of opening a page. */
	readonly folder?: boolean;
	readonly count?: string;
	readonly children?: readonly ISettingsNavNode[];
	readonly collapsed?: boolean;
	/** Draws the row itself, this tall (a phone's profile); it takes no selection. */
	readonly custom?: { readonly height: number; render(container: HTMLElement): IDisposable };
}

const ROW_HEIGHT = 28;
/**
 * A phone's rows are segments of their group (voltMobile.css, "Segmented lists"): a 56px surface
 * and the gap under it. A section's name over its group gets a finger's height.
 */
const PHONE_ROW_HEIGHT = segmentRowHeight();
const PHONE_HEADING_HEIGHT = 44;
/** How far a child row steps in from its parent. */
const NAV_INDENT = 12;

class NavDelegate implements IListVirtualDelegate<ISettingsNavNode> {
	getHeight(node: ISettingsNavNode): number {
		const phone = isVoltCompact();
		if (node.custom) {
			return node.custom.height;
		}
		return node.heading ? (phone ? PHONE_HEADING_HEIGHT : 40) : phone ? PHONE_ROW_HEIGHT : ROW_HEIGHT;
	}
	getTemplateId(node: ISettingsNavNode): string {
		return node.custom ? CustomRowRenderer.ID : NavRenderer.ID;
	}
}

interface INavTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
}

class NavRenderer implements ITreeRenderer<ISettingsNavNode, void, INavTemplate> {
	static readonly ID = 'voltSettingsNav';
	readonly templateId = NavRenderer.ID;

	/** `segmentOf`: where a row stands in its group on a phone; none on a desktop and for a heading. */
	constructor(private readonly segmentOf: (node: ISettingsNavNode) => VoltSegmentPosition | undefined) { }

	renderTemplate(container: HTMLElement): INavTemplate {
		const row = append(container, $('.volt-settings-nav-row'));
		return { row, icon: append(row, $('span.volt-settings-nav-icon')), label: append(row, $('span.volt-settings-nav-label')), count: append(row, $('span.volt-settings-nav-count')) };
	}

	renderElement(element: ITreeNode<ISettingsNavNode, void>, _index: number, template: INavTemplate): void {
		const node = element.element;
		template.row.classList.toggle('heading', !!node.heading);
		template.row.classList.toggle('folder', !!node.folder);
		// Rows are reused; the row itself says whether it paints hover and selection.
		template.row.closest('.monaco-list-row')?.classList.toggle('volt-settings-nav-static', !!node.heading);
		// The tree's own row (its chevron, then this row) is the surface of a phone's segment.
		const surface = template.row.closest<HTMLElement>('.monaco-tl-row');
		if (surface) {
			setVoltSegment(surface, this.segmentOf(node));
		}
		template.icon.replaceChildren();
		const glyph = typeof node.icon === 'function' ? node.icon() : node.icon ? renderIcon(node.icon) : undefined;
		if (glyph) {
			template.icon.appendChild(glyph);
		}
		// A row with no icon starts its label where a sibling's icon would, one indent in from the parent.
		template.icon.hidden = !!node.heading || !glyph;
		template.label.textContent = node.label;
		template.count.textContent = node.count ?? '';
	}

	disposeTemplate(): void { }
}

interface ICustomRowTemplate {
	readonly container: HTMLElement;
	readonly content: MutableDisposable<IDisposable>;
}

class CustomRowRenderer implements ITreeRenderer<ISettingsNavNode, void, ICustomRowTemplate> {
	static readonly ID = 'voltSettingsNavCustom';
	readonly templateId = CustomRowRenderer.ID;

	renderTemplate(container: HTMLElement): ICustomRowTemplate {
		const row = append(container, $('.volt-settings-nav-custom'));
		row.closest('.monaco-list-row')?.classList.add('volt-settings-nav-static', 'volt-settings-nav-custom-row');
		return { container: row, content: new MutableDisposable() };
	}

	renderElement(element: ITreeNode<ISettingsNavNode, void>, _index: number, template: ICustomRowTemplate): void {
		template.content.clear();
		template.container.replaceChildren();
		template.content.value = element.element.custom?.render(template.container);
	}

	disposeTemplate(template: ICustomRowTemplate): void {
		template.content.dispose();
	}
}

/**
 * The settings nav: a workbench tree with square rows that run edge to edge. Volt's pages fold
 * under Volt, extensions under Extensions; headings split the groups.
 */
export class SettingsNav extends Disposable {

	private readonly tree: WorkbenchObjectTree<ISettingsNavNode>;
	private readonly onDidOpenEmitter = this._register(new Emitter<string>());
	/** A page was picked (click or Enter). */
	readonly onDidOpen = this.onDidOpenEmitter.event;
	/** What the user folded or unfolded, kept across rebuilds. */
	private readonly collapsed = new Map<string, boolean>();
	private nodes: readonly ISettingsNavNode[] = [];
	private active: string | undefined;
	private expandAll = false;
	/** A phone: where each row on screen stands in its group of segments, by id. */
	private segments = new Map<string, VoltSegmentPosition>();
	/** Folding a group changes which rows end a group: worked out once the tree has folded it. */
	private readonly segmentsSoon = this._register(new RunOnceScheduler(() => this.syncSegments(), 0));

	constructor(container: HTMLElement, @IInstantiationService instantiationService: IInstantiationService) {
		super();
		const host = append(container, $('.volt-settings-nav'));
		// On a phone the rows' surfaces paint, not the list's rows (the class does nothing elsewhere).
		host.classList.add(VOLT_SEGMENT_LIST_CLASS);
		this.tree = this._register(instantiationService.createInstance(WorkbenchObjectTree<ISettingsNavNode>, 'VoltSettingsNav', host, new NavDelegate(), [new NavRenderer(node => this.segments.get(node.id)), new CustomRowRenderer()], {
			identityProvider: { getId: (node: ISettingsNavNode) => node.id },
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltSettings.nav', "Settings sections"),
				getAriaLabel: (node: ISettingsNavNode) => node.label,
				getRole: (node: ISettingsNavNode) => node.heading || node.custom ? 'presentation' : 'treeitem',
			},
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			hideTwistiesOfChildlessElements: true,
			renderIndentGuides: RenderIndentGuides.None,
			// A click on a group folds or unfolds it; Volt also opens its own page.
			expandOnlyOnTwistieClick: false,
			findWidgetEnabled: false,
			paddingBottom: 8,
		}));
		// The workbench tree takes its indent and sticky rows from the user's tree settings. Children
		// step in a little, and no pinned parent row covers the rows under it.
		this.tree.updateOptions({ indent: NAV_INDENT, enableStickyScroll: false });
		this._register(this.tree.onDidChangeCollapseState(e => {
			const node = e.node.element;
			if (node && !this.expandAll) {
				this.collapsed.set(node.id, e.node.collapsed);
			}
			this.segmentsSoon.schedule();
		}));
		this._register(this.tree.onDidOpen(e => {
			const node = e.element;
			if (!node || node.heading || node.folder || node.custom) {
				this.syncSelection();
				return;
			}
			this.onDidOpenEmitter.fire(node.id);
		}));
		const resize = new (getWindow(container).ResizeObserver)(() => this.tree.layout(host.clientHeight, host.clientWidth));
		resize.observe(host);
		this._register(toDisposable(() => resize.disconnect()));
	}

	/** Replaces the rows. `expandAll` unfolds every group (while a search is typed). */
	setNodes(nodes: readonly ISettingsNavNode[], expandAll: boolean): void {
		this.nodes = nodes;
		this.expandAll = expandAll;
		const toElements = (list: readonly ISettingsNavNode[]): ITreeElement<ISettingsNavNode>[] => list.map(node => ({
			element: node,
			children: node.children?.length ? toElements(node.children) : undefined,
			collapsible: !!node.children?.length,
			collapsed: expandAll ? false : this.collapsed.get(node.id) ?? !!node.collapsed,
		}));
		// Before the rows are drawn: a row reads where it stands as it renders.
		this.segments = this.segmentsOf(node => expandAll ? false : this.collapsed.get(node.id) ?? !!node.collapsed);
		this.tree.setChildren(null, toElements(nodes));
		this.syncSelection();
	}

	/**
	 * Where every row on screen stands in its group, for a phone's segmented list: the rows between
	 * two headings are one group, and a folded group's children are not on screen. None on a desktop.
	 */
	private segmentsOf(isCollapsed: (node: ISettingsNavNode) => boolean): Map<string, VoltSegmentPosition> {
		if (!isVoltCompact()) {
			return new Map();
		}
		const shown: ISettingsNavNode[] = [];
		const walk = (list: readonly ISettingsNavNode[]) => {
			for (const node of list) {
				shown.push(node);
				if (node.children?.length && !isCollapsed(node)) {
					walk(node.children);
				}
			}
		};
		walk(this.nodes);
		return segmentPositionsById(shown, node => node.id, node => node.heading || node.custom ? undefined : 'rows');
	}

	/** After a group folded or unfolded: the rows whose place in their group changed are drawn again. */
	private syncSegments(): void {
		const next = this.segmentsOf(node => {
			try {
				return this.tree.isCollapsed(node);
			} catch {
				// Not in the tree (the rows were replaced meanwhile): as it was last asked to be.
				return this.collapsed.get(node.id) ?? !!node.collapsed;
			}
		});
		const same = next.size === this.segments.size && [...next].every(([id, position]) => this.segments.get(id) === position);
		this.segments = next;
		if (!same) {
			this.tree.rerender();
		}
	}

	/** Lights the open page, unfolding its group so it shows. */
	setActive(id: string): void {
		this.active = id;
		this.syncSelection();
	}

	private syncSelection(): void {
		const find = (list: readonly ISettingsNavNode[], parents: ISettingsNavNode[]): { node: ISettingsNavNode; parents: ISettingsNavNode[] } | undefined => {
			for (const node of list) {
				if (node.id === this.active) {
					return { node, parents };
				}
				const inner = node.children && find(node.children, [...parents, node]);
				if (inner) {
					return inner;
				}
			}
			return undefined;
		};
		const hit = this.active ? find(this.nodes, []) : undefined;
		if (!hit) {
			this.tree.setSelection([]);
			return;
		}
		for (const parent of hit.parents) {
			if (this.tree.isCollapsed(parent)) {
				this.tree.expand(parent);
			}
		}
		this.tree.setSelection([hit.node]);
		this.tree.setFocus([hit.node]);
		// A phone's list is a screen of its own: it stays where it was scrolled, its profile on top at first.
		if (!isVoltCompact()) {
			this.tree.reveal(hit.node);
		}
	}

	focus(): void {
		this.tree.domFocus();
	}
}
