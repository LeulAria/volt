/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/voltBreadcrumbs.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getDomNodePagePosition, getWindow, trackFocus } from '../../../../../base/browser/dom.js';
import { StandardMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { BreadcrumbsItem, BreadcrumbsWidget, IBreadcrumbsItemEvent } from '../../../../../base/browser/ui/breadcrumbs/breadcrumbsWidget.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IIdentityProvider, IKeyboardNavigationLabelProvider, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { TreeFindMode } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { IObjectTreeElement, ITreeFilter, ITreeNode, ITreeRenderer, TreeVisibility } from '../../../../../base/browser/ui/tree/tree.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { createMatches, FuzzyScore, fuzzyScore } from '../../../../../base/common/filters.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { combinedDisposable, Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { defaultBreadcrumbsWidgetStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { breadcrumbsPickerBackground } from '../../../../../platform/theme/common/colorRegistry.js';
import { IEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { setAgentTooltip } from './agentTooltip.js';

/**
 * The agent window's breadcrumbs: where the page is, as VS Code's editor breadcrumbs show where the
 * cursor is. Every crumb can open a picker of the places beside it (the other projects, the other
 * chats on a ticket, the other tabs of a page), so moving sideways is one click and a few letters.
 * Pages describe their own trail (a pane that is an {@link IVoltCrumbSource}, or a registered
 * {@link IVoltCrumbProvider}); the title bar draws it with VS Code's own BreadcrumbsWidget.
 */

/** One place a crumb's picker offers. Groups have children and are not picked themselves. */
export interface IVoltCrumbChoice {
	readonly id: string;
	readonly label: string;
	/** Quieter text after the label: a status, a count, a time. */
	readonly description?: string;
	readonly icon?: ThemeIcon;
	/** Draws the icon itself (a logo, a file icon); wins over `icon`. */
	readonly renderIcon?: (container: HTMLElement) => void;
	/** Where the page is now: focused and marked when the picker opens. */
	readonly current?: boolean;
	readonly children?: readonly IVoltCrumbChoice[];
	/** A group starts open unless this is true. */
	readonly collapsed?: boolean;
	/** What picking it does. A choice without one is a heading. */
	readonly run?: () => void;
}

export interface IVoltCrumb {
	/** Stable across redraws of the same place, so the bar keeps its nodes. */
	readonly id: string;
	readonly label: string;
	readonly icon?: ThemeIcon;
	readonly renderIcon?: (container: HTMLElement) => void;
	readonly tooltip?: string;
	/** Extra classes on the crumb's node (the title bar drops `project` first when it runs out of room). */
	readonly className?: string;
	/** Goes to this place. With choices, the picker opens instead and lists this place first. */
	readonly run?: () => void;
	/** The places beside this one, read when the picker opens. */
	readonly choices?: () => readonly IVoltCrumbChoice[] | Promise<readonly IVoltCrumbChoice[]>;
}

/** What a provider is handed: the open editor, and the crumbs the bar would draw without it. */
export interface IVoltCrumbContext {
	readonly input: EditorInput | undefined;
	readonly pane: IEditorPane | undefined;
	/** The project crumb (with its picker of projects), when the page has a project. */
	readonly project: IVoltCrumb | undefined;
	/** The trail the bar draws when no provider answers: the project, the page's title, its own crumbs. */
	readonly base: readonly IVoltCrumb[];
}

/** An editor pane that knows its own trail (a page with tabs, an issue opened in it). */
export interface IVoltCrumbSource {
	readonly onDidChangeCrumbs: Event<void>;
	voltCrumbs(context: IVoltCrumbContext): readonly IVoltCrumb[] | undefined;
}

export function isVoltCrumbSource(thing: unknown): thing is IVoltCrumbSource {
	return !!thing && typeof (thing as IVoltCrumbSource).voltCrumbs === 'function' && typeof (thing as IVoltCrumbSource).onDidChangeCrumbs === 'function';
}

/** Trails for editors that are not panes of their own page (chats, scratch boards). */
export interface IVoltCrumbProvider {
	/** Lower runs first; the first answer wins. Default 100. */
	readonly order?: number;
	readonly onDidChange?: Event<void>;
	provide(context: IVoltCrumbContext): readonly IVoltCrumb[] | undefined;
}

class CrumbProviderRegistry {
	private readonly providers: IVoltCrumbProvider[] = [];
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;

	register(provider: IVoltCrumbProvider): IDisposable {
		this.providers.push(provider);
		this.providers.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
		const listener = provider.onDidChange?.(() => this._onDidChange.fire());
		this._onDidChange.fire();
		return toDisposable(() => {
			listener?.dispose();
			const index = this.providers.indexOf(provider);
			if (index >= 0) {
				this.providers.splice(index, 1);
				this._onDidChange.fire();
			}
		});
	}

	/** A source pane's own trail, else the first provider's, else the base trail. */
	crumbsFor(context: IVoltCrumbContext): readonly IVoltCrumb[] {
		if (isVoltCrumbSource(context.pane)) {
			const own = context.pane.voltCrumbs(context);
			if (own) {
				return own;
			}
		}
		for (const provider of this.providers) {
			const crumbs = provider.provide(context);
			if (crumbs) {
				return crumbs;
			}
		}
		return context.base;
	}

	/** Tells the bar to draw again (a provider's data changed without an event of its own). */
	refresh(): void {
		this._onDidChange.fire();
	}
}

export const VoltCrumbProviders = new CrumbProviderRegistry();

//#region The bar

class VoltCrumbItem extends BreadcrumbsItem {
	constructor(readonly crumb: IVoltCrumb, private readonly last: boolean) {
		super();
	}

	dispose(): void { }

	equals(other: BreadcrumbsItem): boolean {
		return other instanceof VoltCrumbItem && other.crumb.id === this.crumb.id && other.crumb.label === this.crumb.label
			&& other.last === this.last && other.crumb.icon?.id === this.crumb.icon?.id && !other.crumb.choices === !this.crumb.choices && !other.crumb.run === !this.crumb.run;
	}

	render(container: HTMLElement): void {
		container.classList.add('volt-crumb');
		container.classList.toggle('last', this.last);
		container.classList.toggle('actionable', !!(this.crumb.choices || this.crumb.run));
		if (this.crumb.className) {
			container.classList.add(...this.crumb.className.split(/\s+/).filter(Boolean));
		}
		if (this.crumb.renderIcon || this.crumb.icon) {
			const icon = append(container, $('span.volt-crumb-icon'));
			if (this.crumb.renderIcon) {
				this.crumb.renderIcon(icon);
			} else if (this.crumb.icon) {
				icon.appendChild(renderIcon(this.crumb.icon));
			}
		}
		append(container, $('span.volt-crumb-label')).textContent = this.crumb.label;
		container.setAttribute('aria-label', this.crumb.label);
		if (this.crumb.choices) {
			container.setAttribute('aria-haspopup', 'tree');
		}
		const tip = this.crumb.tooltip ?? (this.crumb.choices ? localize('voltCrumbs.pickTip', "{0}: choose another", this.crumb.label) : undefined);
		if (tip) {
			setAgentTooltip(container, tip);
		}
	}
}

/**
 * VS Code's BreadcrumbsWidget with Volt's crumbs: a click opens the crumb's picker (or goes there when
 * it has none), Left/Right move between crumbs, Enter/Space/Down open, Escape leaves.
 */
export class VoltBreadcrumbs extends Disposable {

	readonly element: HTMLElement;
	private readonly widget: BreadcrumbsWidget;
	private crumbs: readonly IVoltCrumb[] = [];
	private readonly picker = this._register(new DisposableStore());
	private pickerOpen = false;

	private readonly _onDidChangeFocus = this._register(new Emitter<boolean>());
	readonly onDidChangeFocus = this._onDidChangeFocus.event;
	/** The user left the bar with Escape or a pick: give the focus back to the page. */
	private readonly _onDidLeave = this._register(new Emitter<void>());
	readonly onDidLeave = this._onDidLeave.event;

	constructor(
		parent: HTMLElement,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService private readonly contextViewService: IContextViewService,
	) {
		super();
		this.element = append(parent, $('.volt-breadcrumbs'));
		this.widget = new BreadcrumbsWidget(this.element, 3, ScrollbarVisibility.Hidden, Codicon.chevronRight, defaultBreadcrumbsWidgetStyles);
		this._register(toDisposable(() => this.widget.dispose()));
		this._register(this.widget.onDidSelectItem(event => this.onSelect(event)));
		this._register(this.widget.onDidChangeFocus(focused => {
			this.element.classList.toggle('focused', focused);
			this._onDidChangeFocus.fire(focused);
		}));
		this.element.setAttribute('aria-label', localize('voltCrumbs.aria', "Where you are"));
		// Keys reach the widget's own node first and bubble here.
		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, e => this.onKeyDown(e)));
	}

	get items(): readonly IVoltCrumb[] {
		return this.crumbs;
	}

	setCrumbs(crumbs: readonly IVoltCrumb[]): void {
		const same = crumbs.length === this.crumbs.length && crumbs.every((crumb, i) => crumb.id === this.crumbs[i].id && crumb.label === this.crumbs[i].label
			&& !crumb.choices === !this.crumbs[i].choices && !crumb.run === !this.crumbs[i].run && crumb.icon?.id === this.crumbs[i].icon?.id);
		// The newest closures always run; the nodes are only rebuilt when what they show changed.
		this.crumbs = crumbs;
		if (same) {
			return;
		}
		this.widget.setItems(crumbs.map((crumb, i) => new VoltCrumbItem(crumb, i === crumbs.length - 1)));
		this.layout();
	}

	layout(): void {
		this.widget.layout(undefined);
	}

	/** Puts the keyboard on the last crumb (VS Code's Focus Breadcrumbs). */
	focus(): void {
		const items = this.widget.getItems();
		if (!items.length) {
			return;
		}
		this.widget.domFocus();
		this.widget.setFocused(items[items.length - 1]);
	}

	/** Focuses the last crumb and opens its picker (VS Code's Focus and Select Breadcrumbs). */
	focusAndPick(): void {
		const items = this.widget.getItems();
		if (!items.length) {
			return;
		}
		this.widget.domFocus();
		const last = [...items].reverse().find(item => item instanceof VoltCrumbItem && item.crumb.choices) ?? items[items.length - 1];
		this.widget.setFocused(last);
		this.widget.setSelection(last);
	}

	private onKeyDown(e: KeyboardEvent): void {
		switch (e.keyCode) {
			case KeyCode.LeftArrow:
				EventHelper.stop(e, true);
				this.widget.focusPrev();
				return;
			case KeyCode.RightArrow:
				EventHelper.stop(e, true);
				this.widget.focusNext();
				return;
			case KeyCode.Home: {
				EventHelper.stop(e, true);
				const first = this.widget.getItems()[0];
				if (first) {
					this.widget.setFocused(first);
				}
				return;
			}
			case KeyCode.End: {
				EventHelper.stop(e, true);
				const items = this.widget.getItems();
				if (items.length) {
					this.widget.setFocused(items[items.length - 1]);
				}
				return;
			}
			case KeyCode.Enter:
			case KeyCode.Space:
			case KeyCode.DownArrow: {
				const focused = this.widget.getFocused();
				if (focused) {
					EventHelper.stop(e, true);
					this.widget.setSelection(focused);
				}
				return;
			}
			case KeyCode.Escape:
				EventHelper.stop(e, true);
				this.widget.setFocused(undefined);
				this._onDidLeave.fire();
				return;
		}
	}

	private onSelect(event: IBreadcrumbsItemEvent): void {
		if (!(event.item instanceof VoltCrumbItem)) {
			return;
		}
		const crumb = event.item.crumb;
		if (crumb.choices) {
			this.showPicker(crumb, event);
			return;
		}
		this.widget.setSelection(undefined);
		if (crumb.run) {
			crumb.run();
			this.widget.setFocused(undefined);
			this._onDidLeave.fire();
		}
	}

	private showPicker(crumb: IVoltCrumb, event: IBreadcrumbsItemEvent): void {
		if (this.pickerOpen) {
			this.contextViewService.hideContextView();
		}
		const choicesFn = crumb.choices;
		if (!choicesFn) {
			return;
		}
		let picker: VoltCrumbPicker | undefined;
		let anchor: { x: number; y: number } | undefined;
		this.picker.clear();
		this.pickerOpen = true;
		this.element.classList.add('picking');
		interface IHide { readonly picked?: boolean }
		this.contextViewService.showContextView({
			render: parent => {
				picker = this.instantiationService.createInstance(VoltCrumbPicker, parent);
				const focus = trackFocus(parent);
				return combinedDisposable(
					picker,
					focus,
					focus.onDidBlur(() => this.contextViewService.hideContextView()),
					picker.onDidPick(() => this.contextViewService.hideContextView({ picked: true } satisfies IHide)),
					picker.onDidCancel(() => this.contextViewService.hideContextView()),
				);
			},
			getAnchor: () => {
				if (!anchor) {
					const window = getWindow(this.element);
					const maxWidth = window.innerWidth - 8;
					let maxHeight = Math.min(window.innerHeight * 0.7, 420);
					const width = Math.min(maxWidth, Math.max(280, Math.min(420, maxWidth / 3.5)));
					const arrow = 8;
					const box = getDomNodePagePosition(event.node);
					const y = box.top + box.height + arrow;
					if (y + maxHeight >= window.innerHeight) {
						maxHeight = window.innerHeight - y - 30;
					}
					let x = box.left;
					if (x + width >= maxWidth) {
						x = maxWidth - width;
					}
					const arrowOffset = event.payload instanceof StandardMouseEvent
						? Math.min(width - 2 * arrow, Math.max(0, event.payload.posx - x))
						: Math.max(0, box.left + box.width * 0.3 - x);
					// The place itself comes first, so going there is Enter.
					const self: IVoltCrumbChoice | undefined = crumb.run ? { id: `self:${crumb.id}`, label: crumb.label, icon: crumb.icon, renderIcon: crumb.renderIcon, current: true, run: crumb.run } : undefined;
					void Promise.resolve(choicesFn()).then(choices => {
						const list = self && !choices.some(choice => choice.current && !choice.children) ? [self, ...choices] : choices;
						picker?.show(list, maxHeight, width, arrow, arrowOffset);
					});
					anchor = { x, y };
				}
				return anchor;
			},
			onHide: (data?: IHide) => {
				this.pickerOpen = false;
				this.element.classList.remove('picking');
				this.widget.setSelection(undefined);
				if (data?.picked) {
					this.widget.setFocused(undefined);
					this._onDidLeave.fire();
				} else if (this.widget.isDOMFocused()) {
					this.widget.domFocus();
				}
			},
		});
	}
}

//#endregion

//#region The picker

const ROW_HEIGHT = 22;

class ChoiceDelegate implements IListVirtualDelegate<IVoltCrumbChoice> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return 'voltCrumbChoice';
	}
}

interface IChoiceTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: IconLabel;
	readonly check: HTMLElement;
}

class ChoiceRenderer implements ITreeRenderer<IVoltCrumbChoice, FuzzyScore, IChoiceTemplate> {
	readonly templateId = 'voltCrumbChoice';

	renderTemplate(container: HTMLElement): IChoiceTemplate {
		const row = append(container, $('.volt-crumb-choice'));
		const icon = append(row, $('span.volt-crumb-choice-icon'));
		const label = new IconLabel(row, { supportHighlights: true });
		const check = append(row, $('span.volt-crumb-choice-current'));
		return { row, icon, label, check };
	}

	renderElement(node: ITreeNode<IVoltCrumbChoice, FuzzyScore>, _index: number, t: IChoiceTemplate): void {
		const choice = node.element;
		clearNode(t.icon);
		if (choice.renderIcon) {
			choice.renderIcon(t.icon);
		} else if (choice.icon) {
			t.icon.appendChild(renderIcon(choice.icon));
		}
		t.icon.hidden = !choice.renderIcon && !choice.icon;
		t.row.classList.toggle('group', !choice.run && !!choice.children?.length);
		t.row.classList.toggle('current', !!choice.current);
		t.label.setLabel(choice.label, choice.description, { matches: createMatches(node.filterData) });
		clearNode(t.check);
		if (choice.current) {
			t.check.appendChild(renderIcon(Codicon.check));
		}
	}

	disposeTemplate(t: IChoiceTemplate): void {
		t.label.dispose();
	}
}

class ChoiceIdentity implements IIdentityProvider<IVoltCrumbChoice> {
	getId(choice: IVoltCrumbChoice): string {
		return choice.id;
	}
}

class ChoiceNavigationLabel implements IKeyboardNavigationLabelProvider<IVoltCrumbChoice> {
	getKeyboardNavigationLabel(choice: IVoltCrumbChoice): string {
		return choice.description ? `${choice.label} ${choice.description}` : choice.label;
	}
}

class ChoiceAccessibility implements IListAccessibilityProvider<IVoltCrumbChoice> {
	getWidgetAriaLabel(): string {
		return localize('voltCrumbs.pickerAria', "Places");
	}
	getAriaLabel(choice: IVoltCrumbChoice): string {
		const parts = [choice.label, choice.description, choice.current ? localize('voltCrumbs.current', "current") : undefined];
		return parts.filter(Boolean).join(', ');
	}
}

/** VS Code's breadcrumb picker, for Volt's choices: an arrow, a tree that filters as you type, Enter to go. */
export class VoltCrumbPicker extends Disposable {

	private readonly domNode: HTMLElement;
	private tree: WorkbenchObjectTree<IVoltCrumbChoice, FuzzyScore> | undefined;
	private layoutInfo: { maxHeight: number; width: number; arrow: number } | undefined;
	private arrowEl: HTMLElement | undefined;
	private treeHost: HTMLElement | undefined;
	private listHost: HTMLElement | undefined;
	private input: InputBox | undefined;
	private query = '';

	private readonly _onDidPick = this._register(new Emitter<void>());
	readonly onDidPick = this._onDidPick.event;
	private readonly _onDidCancel = this._register(new Emitter<void>());
	readonly onDidCancel = this._onDidCancel.event;

	constructor(
		parent: HTMLElement,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.domNode = append(parent, $('.monaco-breadcrumbs-picker.volt-crumb-picker'));
		this.domNode.tabIndex = -1;
		this._register(toDisposable(() => this.domNode.remove()));
	}

	show(choices: readonly IVoltCrumbChoice[], maxHeight: number, width: number, arrow: number, arrowOffset: number): void {
		if (this._store.isDisposed) {
			return;
		}
		this.arrowEl = append(this.domNode, $('.arrow'));
		this.arrowEl.style.borderWidth = `${arrow}px`;
		this.arrowEl.style.marginLeft = `${arrowOffset}px`;
		this.arrowEl.style.top = `-${2 * arrow}px`;
		this.treeHost = append(this.domNode, $('.volt-crumb-picker-tree'));
		// A long list gets a field that narrows it as you type; a short one is read at a glance.
		if (countPickable(choices) > FILTER_FROM) {
			const inputRow = append(this.treeHost, $('.volt-crumb-picker-input'));
			this.input = this._register(new InputBox(inputRow, undefined, {
				placeholder: localize('voltCrumbs.filter', "Type to filter"),
				ariaLabel: localize('voltCrumbs.filterAria', "Filter places"),
				inputBoxStyles: defaultInputBoxStyles,
			}));
		}
		this.listHost = append(this.treeHost, $('.volt-crumb-picker-list'));
		// No groups: no room kept for a twistie.
		this.domNode.classList.toggle('flat', !choices.some(choice => choice.children?.length));
		this.layoutInfo = { maxHeight, width, arrow };

		const tree = this.tree = this.instantiationService.createInstance(
			WorkbenchObjectTree<IVoltCrumbChoice, FuzzyScore>,
			'VoltCrumbPicker',
			this.listHost,
			new ChoiceDelegate(),
			[new ChoiceRenderer()],
			{
				multipleSelectionSupport: false,
				identityProvider: new ChoiceIdentity(),
				keyboardNavigationLabelProvider: new ChoiceNavigationLabel(),
				accessibilityProvider: new ChoiceAccessibility(),
				defaultFindMode: TreeFindMode.Filter,
				filter: this.createFilter(),
				showNotFoundMessage: false,
				expandOnlyOnTwistieClick: (choice: IVoltCrumbChoice) => !!choice.run,
				overrideStyles: { listBackground: breadcrumbsPickerBackground },
			},
		);
		this._register(toDisposable(() => {
			// A tree cannot be disposed while it is opening the element just picked.
			const window = getWindow(this.domNode);
			window.setTimeout(() => tree.dispose(), 0);
		}));

		const toElement = (choice: IVoltCrumbChoice): IObjectTreeElement<IVoltCrumbChoice> => ({
			element: choice,
			children: choice.children?.map(toElement),
			collapsible: !!choice.children?.length,
			collapsed: !!choice.collapsed,
		});
		tree.setChildren(null, choices.map(toElement));

		this._register(tree.onDidOpen(e => {
			const choice = e.element;
			if (!choice) {
				return;
			}
			if (choice.run) {
				this._onDidPick.fire();
				choice.run();
			} else if (choice.children?.length) {
				tree.toggleCollapsed(choice);
			}
		}));
		this._register(tree.onDidChangeContentHeight(() => this.layout()));
		const pickable = (node: ITreeNode<IVoltCrumbChoice | null, FuzzyScore>) => !!node.element?.run;
		const input = this.input;
		if (input) {
			this._register(input.onDidChange(value => {
				this.query = value.trim();
				tree.refilter();
				if (this.query) {
					tree.focusFirst(undefined, pickable);
					const [first] = tree.getFocus();
					if (first) {
						tree.reveal(first);
					}
				}
			}));
			this._register(addDisposableListener(input.inputElement, EventType.KEY_DOWN, e => {
				if (e.key === 'ArrowDown') {
					EventHelper.stop(e, true);
					tree.domFocus();
					if (!tree.getFocus().length) {
						tree.focusFirst(undefined, pickable);
					}
				} else if (e.key === 'Enter') {
					EventHelper.stop(e, true);
					const [focused] = tree.getFocus();
					if (focused?.run) {
						this._onDidPick.fire();
						focused.run();
					}
				} else if (e.key === 'Escape' && input.value) {
					EventHelper.stop(e, true);
					input.value = '';
				}
			}));
			// Typing in the list goes to the field, as a quick pick would take it.
			this._register(addDisposableListener(this.listHost!, EventType.KEY_DOWN, e => {
				if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
					EventHelper.stop(e, true);
					input.focus();
					input.value = input.value + e.key;
				} else if (e.key === 'Backspace' && input.value) {
					EventHelper.stop(e, true);
					input.focus();
					input.value = input.value.slice(0, -1);
				}
			}));
		}
		this._register(addDisposableListener(this.domNode, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				EventHelper.stop(e, true);
				this._onDidCancel.fire();
			}
		}));

		this.layout();
		const current = findCurrent(choices);
		if (current) {
			tree.reveal(current);
			tree.setFocus([current]);
		} else if (choices.length) {
			tree.focusFirst();
		}
		// Focus once the picker is in its place, and without scrolling: focusing it earlier made the
		// browser scroll the whole window to wherever the picker was before it was placed.
		getWindow(this.domNode).requestAnimationFrame(() => {
			if (this._store.isDisposed) {
				return;
			}
			if (this.input) {
				this.input.inputElement.focus({ preventScroll: true });
			} else {
				tree.domFocus();
			}
		});
	}

	/** Fuzzy over the label (its letters highlighted), plain words over the description; groups show what matches in them. */
	private createFilter(): ITreeFilter<IVoltCrumbChoice, FuzzyScore> {
		return {
			filter: choice => {
				const query = this.query;
				if (!query) {
					return TreeVisibility.Visible;
				}
				if (!choice.run && choice.children?.length) {
					return TreeVisibility.Recurse;
				}
				const low = query.toLowerCase();
				const score = fuzzyScore(query, low, 0, choice.label, choice.label.toLowerCase(), 0);
				if (score) {
					return { visibility: TreeVisibility.Visible, data: score };
				}
				return choice.description?.toLowerCase().includes(low) ? TreeVisibility.Visible : TreeVisibility.Hidden;
			},
		};
	}

	private layout(): void {
		if (!this.tree || !this.layoutInfo || !this.treeHost) {
			return;
		}
		const { maxHeight, width, arrow } = this.layoutInfo;
		const inputHeight = this.input ? INPUT_ROW_HEIGHT : 0;
		const listHeight = Math.max(ROW_HEIGHT, Math.min(maxHeight - 2 * arrow - inputHeight, this.tree.contentHeight + 4));
		const height = listHeight + inputHeight;
		this.domNode.style.width = `${width}px`;
		this.domNode.style.height = `${height + 2 * arrow}px`;
		this.treeHost.style.height = `${height}px`;
		if (this.listHost) {
			this.listHost.style.height = `${listHeight}px`;
		}
		this.tree.layout(listHeight - 4, width - 2);
		this.input?.layout();
	}
}

/** More than this many places to pick from, and the picker gets a filter field. */
const FILTER_FROM = 7;
const INPUT_ROW_HEIGHT = 34;

function countPickable(choices: readonly IVoltCrumbChoice[]): number {
	return choices.reduce((sum, choice) => sum + (choice.run ? 1 : 0) + countPickable(choice.children ?? []), 0);
}

function findCurrent(choices: readonly IVoltCrumbChoice[]): IVoltCrumbChoice | undefined {
	for (const choice of choices) {
		if (choice.current && choice.run) {
			return choice;
		}
		const inner = choice.children && findCurrent(choice.children);
		if (inner) {
			return inner;
		}
	}
	return undefined;
}

//#endregion
