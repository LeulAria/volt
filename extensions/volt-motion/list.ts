/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The film player's lists are VS Code's own list and tree (what WorkbenchList and the Problems tree are
// built on), bundled for a page outside the workbench: its keyboard, focus, selection and scrolling.

import { IListStyles, List } from '../../src/vs/base/browser/ui/list/listWidget.js';
import { ObjectTree } from '../../src/vs/base/browser/ui/tree/objectTree.js';

const color = (name: string, fallback?: string) => `var(--vscode-${name}${fallback ? `, ${fallback}` : ''})`;
const STYLES: IListStyles = {
	listBackground: undefined, listInactiveFocusForeground: undefined,
	listFocusBackground: color('list-focusBackground'), listFocusForeground: color('list-focusForeground'), listFocusOutline: color('list-focusOutline', color('focusBorder', '#0078d4')),
	listActiveSelectionBackground: color('list-activeSelectionBackground', '#04395e'), listActiveSelectionForeground: color('list-activeSelectionForeground', '#ffffff'), listActiveSelectionIconForeground: color('list-activeSelectionIconForeground'),
	listFocusAndSelectionOutline: color('list-focusAndSelectionOutline'), listFocusAndSelectionBackground: color('list-activeSelectionBackground', '#04395e'), listFocusAndSelectionForeground: color('list-activeSelectionForeground', '#ffffff'),
	listInactiveSelectionBackground: color('list-inactiveSelectionBackground', '#37373d'), listInactiveSelectionIconForeground: undefined, listInactiveSelectionForeground: color('list-inactiveSelectionForeground'),
	listInactiveFocusBackground: undefined, listInactiveFocusOutline: undefined, listHoverBackground: color('list-hoverBackground', '#2a2d2e'), listHoverForeground: color('list-hoverForeground'),
	listDropOverBackground: undefined, listDropBetweenBackground: undefined, listSelectionOutline: undefined, listHoverOutline: undefined,
	treeIndentGuidesStroke: color('tree-indentGuidesStroke', '#585858'), treeInactiveIndentGuidesStroke: color('tree-inactiveIndentGuidesStroke', 'transparent'),
	treeStickyScrollBackground: undefined, treeStickyScrollBorder: undefined, treeStickyScrollShadow: undefined, tableColumnsBorder: undefined, tableOddRowsBackgroundColor: undefined,
};
export const ROW = 22;

export interface IRows<T> {
	/** Names the list for screen readers. */
	readonly label: string;
	id(item: T): string;
	/** A row in plain words: read aloud, and what typing jumps to. */
	text(item: T): string;
	/** Fills the row. */
	draw(item: T, row: HTMLElement): void;
	/** The row was clicked or chosen with the keyboard. */
	open(item: T): void;
	/** A button in the row (`data-act`) was pressed. */
	act?(item: T, action: string): void;
}
export interface ITreeItem<T> { readonly item: T; readonly children?: readonly T[] }

interface ITemplate<T> { readonly row: HTMLElement; item?: T }

/** One kind of row; the rows on screen are kept, so they can be drawn again where they are. */
class Rows<T> {
	readonly templateId = 'row';
	readonly shown = new Set<ITemplate<T>>();
	constructor(private readonly rows: IRows<T>) { }
	renderTemplate(container: HTMLElement): ITemplate<T> {
		const row = container.ownerDocument.createElement('div');
		row.className = 'vp-row';
		container.append(row);
		const template: ITemplate<T> = { row };
		for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick']) {
			row.addEventListener(type, event => {
				const button = (event.target as Element).closest<HTMLElement>('[data-act]');
				if (button && template.item !== undefined) {
					event.stopPropagation();
					if (type === 'click') {
						this.rows.act?.(template.item, button.dataset.act!);
					}
				}
			});
		}
		return template;
	}
	fill(item: T, template: ITemplate<T>): void {
		template.item = item;
		this.shown.add(template);
		this.rows.draw(item, template.row);
	}
	clear(template: ITemplate<T>): void {
		template.item = undefined;
		this.shown.delete(template);
	}
	disposeTemplate(template: ITemplate<T>): void {
		this.clear(template);
		template.row.remove();
	}
	redraw(): void {
		for (const template of this.shown) {
			if (template.item !== undefined) {
				this.rows.draw(template.item, template.row);
			}
		}
	}
}

function follow(host: HTMLElement, layout: (height: number, width: number) => void): void {
	const now = () => { if (host.clientHeight && host.clientWidth) { layout(host.clientHeight, host.clientWidth); } };
	new ResizeObserver(now).observe(host);
	now();
}

/** Flat rows in `host`, which gives the list its size. */
export function createList<T>(host: HTMLElement, rows: IRows<T>) {
	const renderer = new Rows(rows);
	const list = new List<T>('film', host, { getHeight: () => ROW, getTemplateId: () => 'row' }, [{
		templateId: 'row', renderTemplate: container => renderer.renderTemplate(container), renderElement: (item, _index, template: ITemplate<T>) => renderer.fill(item, template),
		disposeElement: (_item, _index, template: ITemplate<T>) => renderer.clear(template), disposeTemplate: template => renderer.disposeTemplate(template),
	}], {
		identityProvider: { getId: rows.id }, accessibilityProvider: { getAriaLabel: rows.text, getWidgetAriaLabel: () => rows.label }, keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: rows.text },
		multipleSelectionSupport: false, horizontalScrolling: false, useShadows: false, typeNavigationEnabled: false,
	});
	list.style(STYLES);
	list.onDidChangeSelection(event => { if (event.browserEvent && event.elements[0] !== undefined) { rows.open(event.elements[0]); } });
	// The arrows choose as they go, so the frame and the properties follow.
	list.onDidChangeFocus(event => { if (event.browserEvent?.type === 'keydown' && event.indexes[0] !== undefined) { list.setSelection([event.indexes[0]], event.browserEvent); } });
	follow(host, (height, width) => list.layout(height, width));
	let ids = '';
	return {
		/** Shows `items`; rows that are the same stay where they are and are only drawn again. */
		set(items: readonly T[]): void {
			const next = items.map(rows.id).join('\n');
			if (next === ids && list.length === items.length) {
				renderer.redraw();
				return;
			}
			ids = next;
			list.splice(0, list.length, items);
		},
		redraw: () => renderer.redraw(),
		select(id: string | undefined, reveal = false): void {
			const index = id === undefined ? -1 : Array.from({ length: list.length }, (_, i) => i).findIndex(i => rows.id(list.element(i)) === id);
			if (list.getSelection()[0] !== (index < 0 ? undefined : index)) {
				list.setSelection(index < 0 ? [] : [index]);
				list.setFocus(index < 0 ? [] : [index]);
			}
			if (reveal && index >= 0) {
				list.reveal(index);
			}
		},
		list,
	};
}

/** Rows that open to more, as in the Problems view. A child may take several lines. */
export function createTree<T extends object>(host: HTMLElement, rows: IRows<T> & { tall(item: T): boolean }) {
	const renderer = new Rows(rows);
	const tree = new ObjectTree<T, void>('film-tree', host, { getHeight: () => ROW, getTemplateId: () => 'row', hasDynamicHeight: rows.tall }, [{
		templateId: 'row', renderTemplate: container => renderer.renderTemplate(container), renderElement: (node, _index, template: ITemplate<T>) => renderer.fill(node.element, template),
		disposeElement: (_node, _index, template: ITemplate<T>) => renderer.clear(template), disposeTemplate: template => renderer.disposeTemplate(template),
	}], {
		identityProvider: { getId: rows.id }, accessibilityProvider: { getAriaLabel: rows.text, getWidgetAriaLabel: () => rows.label },
		multipleSelectionSupport: false, horizontalScrolling: false, useShadows: false, typeNavigationEnabled: false, supportDynamicHeights: true, expandOnlyOnTwistieClick: true, indent: 8,
	});
	tree.style(STYLES);
	tree.onDidChangeSelection(event => { const item = event.elements[0]; if (event.browserEvent && item) { rows.open(item); } });
	follow(host, (height, width) => tree.layout(height, width));
	return {
		set(items: readonly ITreeItem<T>[]): void {
			tree.setChildren(null, items.map(({ item, children }) => ({
				element: item, collapsible: !!children?.length, collapsed: !tree.hasElement(item) || tree.isCollapsed(item), children: children?.map(element => ({ element })),
			})));
		},
		tree,
	};
}
