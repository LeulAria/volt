/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './voltMenu.css';
import { $, addDisposableListener, append, clearNode, EventHelper, getDomNodePagePosition, getWindow, isHTMLElement, scheduleAtNextAnimationFrame } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { HighlightedLabel } from '../../../../../../base/browser/ui/highlightedlabel/highlightedLabel.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox } from '../../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../../base/browser/ui/list/list.js';
import { List } from '../../../../../../base/browser/ui/list/listWidget.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IMatch, matchesFuzzy } from '../../../../../../base/common/filters.js';
import { KeyCode, KeyMod } from '../../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { defaultInputBoxStyles, getListStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { setVoltSegment, VOLT_SEGMENT_LIST_CLASS } from '../../../../../../base/browser/ui/voltMobile/voltSegment.js';
import { segmentPositionsById, segmentRowHeight, VOLT_SEGMENT_ROW, VOLT_SEGMENT_ROW_TWO_LINE, VoltSegmentPosition } from '../../../../../../base/browser/ui/voltMobile/voltSegmentModel.js';
import { VoltSheet } from '../../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { isVoltCompact } from '../../../../../../base/browser/ui/voltMobile/voltViewport.js';

export interface IVoltMenuItem<T> {
	readonly id: string;
	readonly label: string;
	/** Muted text after the label, e.g. a path. Ellipsized at the start. */
	readonly description?: string;
	/** Muted text after the label, e.g. a commit subject. Ellipsized at the end, never searched. */
	readonly detail?: string;
	/** Muted second line under the label, e.g. a turn's prompt. Makes the row taller. */
	readonly subtitle?: string;
	/** Line counts after the label, green and red as in a diff. Zero counts are left out. */
	readonly stats?: { readonly additions: number; readonly deletions: number };
	/** Two small bars after the label: CPU and memory, each 0..1 (a machine's load). */
	readonly load?: { readonly cpu: number; readonly memory: number };
	readonly icon?: ThemeIcon | (() => HTMLElement | SVGElement);
	/** Spins the icon (clone in progress). */
	readonly busy?: boolean;
	readonly checked?: boolean;
	/** Picking it leaves the menu open, so a checkbox can toggle and refresh. */
	readonly keepOpen?: boolean;
	readonly disabled?: boolean;
	/** Right-aligned hint such as "⌘⌥A". */
	readonly keybinding?: string;
	/** A small right-aligned count chip, e.g. how many filters a submenu has on. */
	readonly badge?: string;
	/** Right-aligned glyph, e.g. an arrow for items that leave the menu. A factory draws a custom SVG. */
	readonly trailingIcon?: ThemeIcon | (() => HTMLElement | SVGElement);
	/** The trailing glyph shows only while the row is hovered or focused (a hint at what a pick does). */
	readonly trailingOnHover?: boolean;
	/** A small button at the row's end with an action of its own (Resume on a stopped agent); clicking it picks `data`. */
	readonly action?: { readonly icon: ThemeIcon; readonly tooltip: string; readonly data: T; readonly keepOpen?: boolean };
	readonly tooltip?: string;
	/** Also searched, never shown. */
	readonly keywords?: string;
	/** Opens a flyout beside the row on hover, → or Enter. */
	readonly submenu?: IVoltSubmenu<T>;
	/** Picking it turns the root menu's search field into this prompt instead of closing. */
	readonly prompt?: IVoltMenuPrompt;
	/** Stays listed while searching, whatever the query. */
	readonly alwaysShow?: boolean;
	/** Extra classes on the row, for a menu's own styling (a right-aligned link row). */
	readonly className?: string;
	readonly data: T;
}

export interface IVoltMenuSection<T> {
	readonly id: string;
	/** A muted header above the items. Every section after the first gets a divider. */
	readonly title?: string;
	readonly items: readonly IVoltMenuItem<T>[];
	/** Shows only the header until clicked; search always expands it. */
	readonly collapsed?: boolean;
	/** Only listed while the user is searching. */
	readonly searchOnly?: boolean;
	/** Shown in place of items when the section is empty. */
	readonly emptyMessage?: string;
	/** Rows made from what was typed (a folder path), listed first while searching and never filtered out. */
	readonly fromQuery?: (query: string) => readonly IVoltMenuItem<T>[];
}

/**
 * A value asked for in the search field, as VS Code's quick input does after "Create new
 * branch...": Enter submits, Escape goes back to the list.
 */
export interface IVoltMenuPrompt {
	readonly placeholder: string;
	/** Shown under the field while the value is valid. */
	readonly hint?: string;
	/** Start from what was typed in the search. */
	readonly useQuery?: boolean;
	readonly validate?: (value: string) => string | undefined;
	/** A rejection's message is shown and the menu stays open; otherwise the menu closes. */
	readonly onSubmit: (value: string) => Promise<void>;
	/** Where the value goes, as a row under the hint (the folder a new project is made in). */
	readonly destination?: IVoltMenuPromptDestination;
}

/**
 * A row under a prompt's hint that says where its value goes and changes it: a click, or ↓ then
 * Enter, runs `change` with the menu set aside (hidden, but its prompt and typed value kept) and
 * comes back to the prompt.
 */
export interface IVoltMenuPromptDestination {
	/** Read again after `change`, e.g. "~/Desktop/Projects". */
	readonly label: () => string;
	readonly icon?: ThemeIcon | (() => HTMLElement | SVGElement);
	readonly tooltip?: string;
	/** Asks for another one, e.g. in Volt's folder picker. */
	readonly change: () => Promise<void>;
}

export type VoltMenuSections<T> = readonly IVoltMenuSection<T>[] | ((query: string, token: CancellationToken) => Promise<readonly IVoltMenuSection<T>[]> | readonly IVoltMenuSection<T>[]);

export interface IVoltMenuSearch {
	readonly placeholder: string;
	readonly ariaLabel?: string;
	/** Show the magnifier in front of the field, or this icon instead. Defaults to false, like the other menus. */
	readonly icon?: boolean | (() => HTMLElement);
	/** The sections function filters by the query; otherwise sections load once and filter locally. */
	readonly remote?: boolean;
}

/** The content of a flyout. Picks go to the root menu's `onPick`. */
/** A line above the list ("2 edits" · Clear All): a title and an optional text button. */
export interface IVoltMenuHeading {
	readonly title: string | (() => string);
	readonly action?: { readonly label: string; readonly run: () => void };
}

export interface IVoltSubmenu<T> {
	readonly search?: IVoltMenuSearch;
	readonly heading?: IVoltMenuHeading;
	readonly sections: VoltMenuSections<T>;
	readonly footer?: readonly IVoltMenuItem<T>[];
	readonly width?: number;
	/** The list's tallest, in px, before it scrolls. Defaults to 360. */
	readonly maxListHeight?: number;
	readonly emptyMessage?: string;
	/** Extra classes on the menu, for its own styling; a flyout takes its submenu's. */
	readonly className?: string;
}

export interface IVoltMenuOptions<T> extends IVoltSubmenu<T> {
	readonly anchor: HTMLElement;
	/** Preferred side; flips when there is no room. */
	readonly position?: 'below' | 'above';
	readonly align?: 'left' | 'right';
	/** Space between the menu and the anchor, on whichever side the menu lands. */
	readonly gap?: number;
	/** Something stacked on top of the anchor that the menu should not cover (the composer's chips). */
	readonly above?: () => HTMLElement | undefined;
	readonly ariaLabel: string;
	readonly onPick: (item: IVoltMenuItem<T>) => void | Promise<void>;
	readonly onHide?: () => void;
}

export interface IVoltMenuHandle extends IDisposable {
	/** Re-reads the sections, e.g. after async data arrived. */
	refresh(): void;
}

type Row<T> =
	| { readonly kind: 'header'; readonly id: string; readonly title: string; readonly collapsible: boolean; readonly collapsed: boolean }
	| { readonly kind: 'item'; readonly id: string; readonly item: IVoltMenuItem<T>; readonly matches?: IMatch[] }
	| { readonly kind: 'separator'; readonly id: string }
	| { readonly kind: 'message'; readonly id: string; readonly text: string; readonly error?: boolean }
	| { readonly kind: 'destination'; readonly id: string; readonly destination: IVoltMenuPromptDestination; readonly label: string };

const ROW_HEIGHT = 30;
const TWO_LINE_ROW_HEIGHT = 46;
/** What a row grows by under a finger (a 44px target; a touch screen has no pointer precision); see voltMenu.css `.coarse`. */
const COARSE_ROW_EXTRA = 14;
const HEADER_HEIGHT = 22;
const SEPARATOR_HEIGHT = 1;
/**
 * In a phone's sheet the rows are segments of their section (voltMobile.css, "Segmented lists"): a
 * section's name is a label over its group, and the room between two groups stands for the rule.
 */
const SHEET_HEADER_HEIGHT = 40;
const SHEET_SEPARATOR_HEIGHT = 12;
const SHEET_MESSAGE_HEIGHT = 44;
const MAX_LIST_HEIGHT = 360;
/** Space kept between a menu and the window's top or bottom edge. */
const WINDOW_MARGIN = 8;
/** Space between a menu and its trigger when the caller names none, above or below alike. */
const DEFAULT_ANCHOR_GAP = 6;
/** A list squeezed below this many px flips to the roomier side instead (when that side has more). */
const MIN_FIT_HEIGHT = 160;
const ASYNC_DEBOUNCE_MS = 80;
/** Long enough to cross into a flyout diagonally without it closing. */
const FLYOUT_DELAY_MS = 120;

/** The menu open right now, so clicking its trigger again closes it. */
let openMenu: { readonly anchor: HTMLElement; readonly hide: () => void } | undefined;

/**
 * A Cursor-style dropdown anchored to a trigger: a search field, sections with dividers, a check
 * on the current item, flyout submenus, and full keyboard support. Rows are virtualized, so long
 * lists (branches, recents) stay fast.
 */
export function showVoltMenu<T>(contextViewService: IContextViewService, options: IVoltMenuOptions<T>): IVoltMenuHandle {
	if (openMenu?.anchor === options.anchor) {
		openMenu.hide();
		return { refresh: () => { }, dispose: () => { } };
	}
	// A phone has no room beside the anchor: the same menu rises from the bottom edge instead.
	if (isVoltCompact()) {
		return showVoltMenuSheet(options);
	}
	let widget: VoltMenuWidget<T> | undefined;
	let hidden = false;
	/** Hidden while a dialog it opened is up (the folder picker): presses in that dialog keep it. */
	let setAside = false;
	const hide = () => {
		if (!hidden) {
			hidden = true;
			contextViewService.hideContextView();
		}
	};
	const anchorRect = () => {
		const covered = options.above?.();
		const gap = options.gap ?? DEFAULT_ANCHOR_GAP;
		const page = getDomNodePagePosition(options.anchor);
		const top = covered ? Math.min(page.top, getDomNodePagePosition(covered).top) : page.top;
		return { x: page.left, y: top - gap, width: page.width, height: page.top + page.height - top + gap * 2 };
	};
	// The room above and below the anchor. A menu taller than both would be laid over the anchor
	// and pushed sideways by the context view, so the list shrinks to fit instead.
	const room = (): IVoltMenuRoom => {
		const rect = anchorRect();
		const win = getWindow(options.anchor);
		const above = rect.y - WINDOW_MARGIN;
		const below = win.innerHeight - (rect.y + rect.height) - WINDOW_MARGIN;
		return options.position === 'above' ? { preferred: above, other: below } : { preferred: below, other: above };
	};
	contextViewService.showContextView({
		getAnchor: () => {
			// Read on every layout (a resize, the composer moving): refit the list to the room first.
			widget?.fit();
			// Grow the anchor by the gap so the menu keeps its distance whichever side it lands on,
			// and up over whatever sits on top of it so the menu opens above that too.
			return anchorRect();
		},
		anchorAlignment: options.align === 'right' ? AnchorAlignment.RIGHT : AnchorAlignment.LEFT,
		anchorPosition: options.position === 'above' ? AnchorPosition.ABOVE : AnchorPosition.BELOW,
		canRelayout: true,
		render: container => {
			const store = new DisposableStore();
			// The context view only reports events inside itself, so watch the page for a press
			// anywhere else. The trigger toggles the menu on its own click.
			store.add(addDisposableListener(getWindow(options.anchor).document, 'mousedown', e => {
				if (setAside || !(e.target instanceof Node) || contextViewService.getContextViewElement().contains(e.target) || options.anchor.contains(e.target)) {
					return;
				}
				hide();
			}, true));
			options.anchor.classList.add('open');
			options.anchor.setAttribute('aria-expanded', 'true');
			openMenu = { anchor: options.anchor, hide };
			store.add(toDisposable(() => {
				options.anchor.classList.remove('open');
				options.anchor.setAttribute('aria-expanded', 'false');
				if (openMenu?.anchor === options.anchor) {
					openMenu = undefined;
				}
			}));
			const host = append(container, $('.volt-menu-host'));
			// The gap is in the anchor rect, on whichever side the menu lands.
			host.style.marginTop = '0';
			store.add(toDisposable(() => host.remove()));
			widget = store.add(new VoltMenuWidget<T>(host, options, {
				hide,
				relayout: () => contextViewService.layout(),
				room,
				setAside: async run => {
					setAside = true;
					host.classList.add('set-aside');
					try {
						await run();
					} finally {
						setAside = false;
						host.classList.remove('set-aside');
					}
				},
				pick: item => options.onPick(item),
				className: options.className,
				ariaLabel: options.ariaLabel,
			}));
			return store;
		},
		onHide: () => {
			hidden = true;
			widget = undefined;
			options.onHide?.();
		},
	});
	return {
		refresh: () => widget?.refresh(),
		dispose: hide,
	};
}

/**
 * The menu as a bottom sheet (a phone): the same rows, search, prompts and footer; a submenu slides
 * over the list with a Back row instead of flying out beside it. No row is highlighted and the
 * search field waits for a tap, so the keyboard stays down until the user wants to type.
 */
function showVoltMenuSheet<T>(options: IVoltMenuOptions<T>): IVoltMenuHandle {
	const container = options.anchor.closest<HTMLElement>('.monaco-workbench') ?? options.anchor.ownerDocument.body;
	let widget: VoltMenuWidget<T> | undefined;
	const sheet = new VoltSheet({
		container,
		ariaLabel: options.ariaLabel,
		className: ['volt-menu-sheet', options.className].filter(Boolean).join(' '),
		canDragFrom: () => widget?.atTop() ?? true,
	});
	const hide = () => sheet.hide();
	options.anchor.classList.add('open');
	options.anchor.setAttribute('aria-expanded', 'true');
	openMenu = { anchor: options.anchor, hide };
	const host = append(sheet.body, $('.volt-menu-host.in-sheet'));
	widget = new VoltMenuWidget<T>(host, options, {
		hide,
		relayout: () => {
			widget?.fit();
			sheet.layout();
		},
		room: () => ({ preferred: sheet.maxBodyHeight(), other: 0 }),
		setAside: async run => {
			sheet.setAside(true);
			try {
				await run();
			} finally {
				sheet.setAside(false);
			}
		},
		pick: item => options.onPick(item),
		className: options.className,
		ariaLabel: options.ariaLabel,
		sheet: true,
	});
	const sizing = sheet.onDidResize(() => widget?.fit());
	sheet.onDidHide(() => {
		sizing.dispose();
		widget?.dispose();
		widget = undefined;
		options.anchor.classList.remove('open');
		options.anchor.setAttribute('aria-expanded', 'false');
		if (openMenu?.anchor === options.anchor) {
			openMenu = undefined;
		}
		sheet.dispose();
		options.onHide?.();
	});
	sheet.show();
	widget.fit();
	sheet.layout(false);
	return {
		refresh: () => widget?.refresh(),
		dispose: hide,
	};
}

/** Height in px a menu may take beside its anchor: on its preferred side and on the other one. */
interface IVoltMenuRoom {
	readonly preferred: number;
	readonly other: number;
}

interface IWidgetContext<T> {
	readonly hide: () => void;
	readonly relayout: () => void;
	/** Set on root menus: the room around the anchor, which caps the list's height. */
	readonly room?: () => IVoltMenuRoom;
	/** Set on root menus: hides the menu while `run` is busy, without closing it. */
	readonly setAside?: (run: () => Promise<void>) => Promise<void>;
	readonly pick: (item: IVoltMenuItem<T>) => void | Promise<void>;
	readonly className?: string;
	readonly ariaLabel: string;
	/** Set on flyouts: closes this flyout and returns focus to the parent row. */
	readonly back?: () => void;
	/** Set on flyouts: the root menu asks for a prompt's value in its own search field. */
	readonly prompt?: (prompt: IVoltMenuPrompt) => void;
	/** Set on hover-opened flyouts: no row is highlighted until the pointer or keyboard enters. */
	readonly idle?: boolean;
	/** In a bottom sheet (a phone): full width, flyouts slide over the list, nothing focused or highlighted at first. */
	readonly sheet?: boolean;
}

class VoltMenuWidget<T> extends Disposable {

	readonly root: HTMLElement;
	private readonly input: InputBox | undefined;
	private readonly listHost: HTMLElement;
	private readonly list: List<Row<T>>;
	private readonly footerHost: HTMLElement;
	private readonly footerRows: { readonly item: IVoltMenuItem<T>; readonly element: HTMLElement }[] = [];
	private readonly expanded = new Set<string>();
	private readonly flyout = this._register(new MutableDisposable<DisposableStore>());
	private flyoutWidget: VoltMenuWidget<T> | undefined;
	private flyoutItem: IVoltMenuItem<T> | undefined;
	/** The open flyout's row; a refresh renders rows anew, so it is found again after one. */
	private flyoutRow: HTMLElement | undefined;
	private flyoutTimer: ReturnType<typeof setTimeout> | undefined;
	private rows: Row<T>[] = [];
	/** In a phone's sheet: the rows are segments of their groups, and where each stands in its group, by id. */
	private readonly segmented: boolean;
	private segments: ReadonlyMap<string, VoltSegmentPosition> = new Map();
	/** The list's height for its rows; `listHeight` is what it got after fitting the window. */
	private naturalListHeight = 0;
	private listHeight = -1;
	private sections: readonly IVoltMenuSection<T>[] = [];
	/** Navigable positions: list rows first, then footer rows. */
	private active = -1;
	private idle: boolean;
	private loadCts: CancellationTokenSource | undefined;
	private loadTimer: ReturnType<typeof setTimeout> | undefined;
	private busy = false;
	private prompting: { readonly prompt: IVoltMenuPrompt; error?: string; submitting: boolean; changing?: boolean } | undefined;
	private syncHeading: (() => void) | undefined;

	constructor(
		private readonly host: HTMLElement,
		private readonly options: IVoltSubmenu<T>,
		private readonly context: IWidgetContext<T>,
	) {
		super();
		this.idle = !!context.idle || !!context.sheet;
		this.segmented = !!context.sheet && isVoltCompact();
		this.root = append(host, $('.volt-menu'));
		this.root.classList.toggle('coarse', coarsePointer());
		this.root.classList.toggle('in-sheet', !!context.sheet);
		if (context.className) {
			this.root.classList.add(...context.className.split(' '));
		}
		if (!context.sheet) {
			this.root.style.width = `${options.width ?? 300}px`;
		}
		// A submenu in a sheet slides over its parent: a Back row leads it.
		if (context.sheet && context.back) {
			const back = append(this.root, $('button.volt-menu-sheet-back')) as HTMLButtonElement;
			back.type = 'button';
			back.appendChild(renderIcon(Codicon.chevronLeft));
			append(back, $('span.label')).textContent = context.ariaLabel;
			back.setAttribute('aria-label', localize('voltMenu.back', "Back to the previous menu"));
			const goBack = context.back;
			this._register(addDisposableListener(back, 'click', () => goBack()));
		}
		this.root.tabIndex = -1;
		this.root.setAttribute('role', 'dialog');
		this.root.setAttribute('aria-label', context.ariaLabel);
		this._register(toDisposable(() => {
			this.footerRows.forEach(row => disposeRowLabel(row.element));
			if (this.flyoutTimer) {
				clearTimeout(this.flyoutTimer);
			}
			this.loadCts?.dispose(true);
			if (this.loadTimer) {
				clearTimeout(this.loadTimer);
			}
			this.root.remove();
		}));

		if (options.search) {
			const searchRow = append(this.root, $('.volt-menu-search'));
			if (options.search.icon) {
				const icon = options.search.icon === true ? renderIcon(Codicon.search) : options.search.icon();
				searchRow.appendChild(icon).classList.add('volt-menu-search-icon');
			}
			this.input = this._register(new InputBox(searchRow, undefined, {
				placeholder: options.search.placeholder,
				ariaLabel: options.search.ariaLabel ?? options.search.placeholder,
				tooltip: '',
				inputBoxStyles: { ...defaultInputBoxStyles, inputBackground: 'transparent', inputBorder: 'transparent' },
			}));
			this.input.inputElement.setAttribute('role', 'combobox');
			this.input.inputElement.setAttribute('aria-expanded', 'true');
			this._register(this.input.onDidChange(() => {
				if (this.prompting) {
					this.prompting.error = undefined;
					this.renderPrompt();
					return;
				}
				this.closeFlyout();
				// A sheet highlights nothing until the user types: then Enter picks the best match.
				if (context.sheet && this.query) {
					this.idle = false;
				}
				if (options.search?.remote) {
					this.load();
				} else {
					this.render();
				}
			}));
		}

		if (options.heading) {
			const heading = options.heading;
			const row = append(this.root, $('.volt-menu-heading'));
			const title = append(row, $('span.title'));
			this.syncHeading = () => title.textContent = typeof heading.title === 'function' ? heading.title() : heading.title;
			this.syncHeading();
			if (heading.action) {
				const action = heading.action;
				const button = append(row, $('button.action')) as HTMLButtonElement;
				button.type = 'button';
				button.textContent = action.label;
				this._register(addDisposableListener(button, 'mousedown', e => e.preventDefault()));
				this._register(addDisposableListener(button, 'click', e => {
					e.preventDefault();
					e.stopPropagation();
					this.context.hide();
					action.run();
				}));
			}
		}

		this.listHost = append(this.root, $('.volt-menu-list'));
		// In a phone's sheet the rows' surfaces paint, not the list's rows.
		this.listHost.classList.toggle(VOLT_SEGMENT_LIST_CLASS, this.segmented);
		const segmentOf: SegmentOf<T> = row => this.segments.get(row.id);
		this.list = this._register(new List<Row<T>>('VoltMenu', this.listHost, new RowDelegate<T>(this.segmented), [
			new HeaderRenderer<T>(),
			new ItemRenderer<T>(segmentOf),
			new SeparatorRenderer<T>(),
			new MessageRenderer<T>(),
			new DestinationRenderer<T>(segmentOf),
		], {
			identityProvider: { getId: row => row.id },
			multipleSelectionSupport: false,
			keyboardSupport: false,
			mouseSupport: true,
			horizontalScrolling: false,
			alwaysConsumeMouseWheel: true,
			setRowLineHeight: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => context.ariaLabel,
				getWidgetRole: () => 'listbox',
				getRole: row => row.kind === 'item' || row.kind === 'destination' ? 'option' : 'presentation',
				getAriaLabel: row => row.kind === 'item'
					? [row.item.label, row.item.description, row.item.checked ? localize('voltMenu.current', "current") : undefined].filter(Boolean).join(', ')
					: row.kind === 'destination' ? localize('voltMenu.destinationAria', "{0}, Enter to change", row.label)
						: row.kind === 'header' ? row.title : row.kind === 'message' ? row.text : null,
			},
		}));
		this.list.style(getListStyles({
			listBackground: 'transparent',
			listFocusBackground: 'transparent',
			listActiveSelectionBackground: 'transparent',
			listInactiveSelectionBackground: 'transparent',
			listFocusAndSelectionBackground: 'transparent',
			listHoverBackground: 'transparent',
			listFocusOutline: 'transparent',
			listInactiveFocusOutline: 'transparent',
			listFocusAndSelectionOutline: 'transparent',
		}));
		// Rows that move under a still pointer (typing filters the list) also fire mouse events;
		// only a pointer that moved picks the active row, so the search keeps its best match.
		let pointer: string | undefined;
		this._register(this.list.onMouseMove(e => {
			const point = `${e.browserEvent.clientX},${e.browserEvent.clientY}`;
			if (point === pointer) {
				return;
			}
			pointer = point;
			// A prompt's Enter submits; a pointer resting on its destination row must not take that over.
			if (this.prompting) {
				return;
			}
			if (e.index !== undefined && e.index !== this.active && this.isNavigable(e.index)) {
				this.idle = false;
				this.setActive(e.index, false);
				this.hoverFlyout();
			}
		}));
		const activate = (index: number | undefined, target: EventTarget | null | undefined) => {
			if (index === undefined) {
				return;
			}
			const row = this.rows[index];
			if (row?.kind === 'header' && row.collapsible) {
				this.toggleSection(row.id);
			} else if (row?.kind === 'destination') {
				void this.changeDestination();
			} else if (row?.kind === 'item') {
				const action = row.item.action;
				if (action && isHTMLElement(target) && target.closest('.volt-menu-action')) {
					void this.pick({ ...row.item, submenu: undefined, prompt: undefined, data: action.data, keepOpen: action.keepOpen ?? row.item.keepOpen });
					return;
				}
				void this.pick(row.item);
			}
		};
		this._register(this.list.onMouseClick(e => activate(e.index, e.browserEvent.target)));
		// A finger's tap: the list's Gesture cancels the click it would send, so a sheet's rows only lit up.
		this._register(this.list.onTap(e => activate(e.index, e.browserEvent.initialTarget)));
		// Clicking a row must not pull focus out of the search field.
		this._register(addDisposableListener(this.listHost, 'mousedown', e => e.preventDefault()));

		this.footerHost = append(this.root, $('.volt-menu-footer'));
		this.renderFooter();

		this._register(addDisposableListener(this.root, 'keydown', e => this.onKeyDown(e)));

		this.load(true);
		// In a sheet the search field waits for a tap: focusing it would raise the keyboard over the rows.
		scheduleAtNextAnimationFrame(getWindow(this.root), () => context.sheet ? this.root.focus({ preventScroll: true }) : this.focus());
	}

	/** The list is scrolled to its top, so a pull down moves the sheet holding the menu. */
	atTop(): boolean {
		return (this.flyoutWidget?.atTop() ?? true) && this.list.scrollTop <= 0;
	}

	focus(): void {
		// A sheet keeps the keyboard down: the search field takes focus only from a tap.
		if (this.context.sheet) {
			this.root.focus({ preventScroll: true });
			return;
		}
		if (this.idle) {
			this.idle = false;
			if (this.active < 0) {
				this.setActive(this.firstNavigable(), true);
			}
		}
		(this.input?.inputElement ?? this.root).focus();
	}

	refresh(): void {
		this.syncHeading?.();
		this.load(true);
		this.flyoutWidget?.refresh();
	}

	private get query(): string {
		return this.input?.value.trim() ?? '';
	}

	private load(immediate = false): void {
		this.loadCts?.dispose(true);
		if (this.loadTimer) {
			clearTimeout(this.loadTimer);
			this.loadTimer = undefined;
		}
		const source = this.options.sections;
		if (typeof source !== 'function') {
			this.sections = source;
			this.render();
			return;
		}
		const cts = this.loadCts = new CancellationTokenSource();
		const run = async () => {
			const result = source(this.options.search?.remote ? this.query : '', cts.token);
			if (Array.isArray(result)) {
				this.sections = result;
				this.render();
				return;
			}
			this.busy = true;
			if (!this.sections.length) {
				this.render();
			}
			try {
				const sections = await result;
				if (!cts.token.isCancellationRequested) {
					this.sections = sections;
				}
			} finally {
				if (!cts.token.isCancellationRequested) {
					this.busy = false;
					this.render();
				}
			}
		};
		if (immediate) {
			void run();
		} else {
			this.loadTimer = setTimeout(() => void run(), ASYNC_DEBOUNCE_MS);
		}
	}

	private render(): void {
		if (this.prompting) {
			// Sections that finish loading while a prompt is up wait for it to end.
			this.renderPrompt();
			return;
		}
		const query = this.query;
		const filterLocally = !this.options.search?.remote;
		const rows: Row<T>[] = [];
		for (const section of this.sections) {
			if (section.searchOnly && !query) {
				continue;
			}
			const items: Row<T>[] = query && section.fromQuery
				? section.fromQuery(query).map(item => ({ kind: 'item', id: `${section.id}:${item.id}`, item }))
				: [];
			for (const item of section.items) {
				if (!query || !filterLocally) {
					items.push({ kind: 'item', id: `${section.id}:${item.id}`, item });
					continue;
				}
				if (item.alwaysShow) {
					items.push({ kind: 'item', id: `${section.id}:${item.id}`, item });
					continue;
				}
				// Flyout rows are ways in, not results; they stay out of a search.
				if (item.submenu) {
					continue;
				}
				const matches = matchesFuzzy(query, item.label, true);
				if (matches || matchesFuzzy(query, item.description ?? '', true) || matchesFuzzy(query, item.keywords ?? '', true)) {
					items.push({ kind: 'item', id: `${section.id}:${item.id}`, item, matches: matches ?? undefined });
				}
			}
			if (!items.length && (query || !section.emptyMessage)) {
				continue;
			}
			const collapsible = !!section.collapsed && !query;
			const collapsed = collapsible && !this.expanded.has(section.id);
			if (rows.length) {
				rows.push({ kind: 'separator', id: `${section.id}:sep` });
			}
			if (section.title) {
				rows.push({ kind: 'header', id: section.id, title: section.title, collapsible, collapsed });
			}
			if (collapsed) {
				continue;
			}
			if (!items.length && section.emptyMessage) {
				rows.push({ kind: 'message', id: `${section.id}:empty`, text: section.emptyMessage });
			}
			rows.push(...items);
		}
		if (!rows.length) {
			const text = this.busy
				? localize('voltMenu.loading', "Loading...")
				: this.options.emptyMessage ?? localize('voltMenu.noResults', "No results");
			rows.push({ kind: 'message', id: 'empty', text });
		}
		const previous = this.active >= 0 && this.active < this.rows.length ? this.rows[this.active]?.id : undefined;
		// A refresh hands out new items; keep the open flyout tied to its row's new one.
		const flyoutId = this.flyoutItem?.id;
		const flyoutRow = flyoutId === undefined ? undefined : rows.find(row => row.kind === 'item' && row.item.id === flyoutId);
		if (flyoutRow?.kind === 'item') {
			this.flyoutItem = flyoutRow.item;
		}
		this.showRows(rows);
		if (flyoutRow && this.flyoutRow) {
			const element = this.list.getHTMLElement().querySelector<HTMLElement>(`.monaco-list-row[data-index="${rows.indexOf(flyoutRow)}"]`);
			if (element && element !== this.flyoutRow) {
				this.flyoutRow.classList.remove('flyout-open');
				element.classList.add('flyout-open');
				this.flyoutRow = element;
			}
		}
		// Keep the same row active across refreshes; otherwise start on the checked row or the first one.
		let next = previous && !query ? rows.findIndex(row => row.id === previous && row.kind === 'item') : -1;
		if (next < 0 && !query && !this.idle) {
			next = rows.findIndex(row => row.kind === 'item' && row.item.checked);
		}
		if (next < 0 && query) {
			// Enter should take the best match, not an action that is always listed.
			next = rows.findIndex((row, index) => row.kind === 'item' && !row.item.alwaysShow && this.isNavigable(index));
		}
		if (next < 0 && !this.idle) {
			next = this.firstNavigable();
		}
		this.setActive(next, true);
		scheduleAtNextAnimationFrame(getWindow(this.root), () => this.context.relayout());
	}

	private showRows(rows: Row<T>[]): void {
		this.rows = rows;
		// Before the rows are set (a row reads where it stands as it renders): the items between two
		// titles, rules or notes are one group.
		this.segments = this.segmented
			? segmentPositionsById(rows, row => row.id, row => row.kind === 'item' || row.kind === 'destination' ? 'rows' : undefined)
			: new Map();
		this.list.splice(0, this.list.length, rows);
		// A sheet is as tall as the screen allows; fit() caps it there.
		const cap = this.context.sheet ? Number.MAX_SAFE_INTEGER : this.options.maxListHeight ?? MAX_LIST_HEIGHT;
		this.naturalListHeight = Math.min(cap, rows.reduce((sum, row) => sum + rowHeight(row, this.segmented), 0));
		this.listHeight = -1;
		this.fit();
	}

	/**
	 * Sizes the list to its rows, shrunk (it scrolls) when the whole menu would fit on neither side
	 * of the anchor. The context view then keeps it on one side, aligned with the anchor, instead
	 * of laying it over the anchor and shifting it sideways.
	 */
	fit(): void {
		let height = this.naturalListHeight;
		const room = this.context.room?.();
		if (room) {
			// Search field, heading, footer, borders and the host's margin.
			const chrome = this.root.offsetHeight - this.listHost.offsetHeight + 4;
			const total = height + chrome;
			if (total > room.preferred && total > room.other) {
				const space = room.preferred >= MIN_FIT_HEIGHT + chrome || room.preferred >= room.other ? room.preferred : room.other;
				height = Math.max(Math.min(height, ROW_HEIGHT), Math.min(height, space - chrome));
			}
		}
		if (height === this.listHeight) {
			return;
		}
		this.listHeight = height;
		this.listHost.style.height = `${height}px`;
		this.list.layout(height);
	}

	private renderFooter(): void {
		this.footerRows.forEach(row => disposeRowLabel(row.element));
		clearNode(this.footerHost);
		this.footerRows.length = 0;
		const footer = this.options.footer ?? [];
		this.footerHost.classList.toggle('hidden', !footer.length);
		for (const item of footer) {
			const element = append(this.footerHost, $('.volt-menu-row.volt-menu-item'));
			element.setAttribute('role', 'button');
			renderItem(element, item, undefined);
			element.classList.toggle('disabled', !!item.disabled);
			if (item.className) {
				element.classList.add(...item.className.split(' '));
			}
			this._register(addDisposableListener(element, 'mouseenter', () => {
				this.setActive(this.rows.length + this.footerRows.findIndex(row => row.element === element), false);
				this.hoverFlyout();
			}));
			this._register(addDisposableListener(element, 'mousedown', e => EventHelper.stop(e, true)));
			this._register(addDisposableListener(element, 'click', e => {
				EventHelper.stop(e, true);
				void this.pick(item);
			}));
			this.footerRows.push({ item, element });
		}
	}

	private isNavigable(index: number): boolean {
		if (index < this.rows.length) {
			const row = this.rows[index];
			return row?.kind === 'item' ? !row.item.disabled : row?.kind === 'destination';
		}
		// A prompt hides the footer.
		const footer = this.footerRows[index - this.rows.length];
		return !!footer && !footer.item.disabled && !this.prompting;
	}

	private firstNavigable(): number {
		const total = this.rows.length + this.footerRows.length;
		for (let i = 0; i < total; i++) {
			if (this.isNavigable(i)) {
				return i;
			}
		}
		return -1;
	}

	private setActive(index: number, reveal: boolean): void {
		this.active = index;
		const inList = index >= 0 && index < this.rows.length;
		this.list.setFocus(inList ? [index] : []);
		if (inList && reveal) {
			this.list.reveal(index);
		}
		this.footerRows.forEach((row, i) => row.element.classList.toggle('active', index === this.rows.length + i));
		const activeId = inList ? this.list.getElementID(index) : undefined;
		if (this.input) {
			if (activeId) {
				this.input.inputElement.setAttribute('aria-activedescendant', activeId);
			} else {
				this.input.inputElement.removeAttribute('aria-activedescendant');
			}
		}
	}

	private move(delta: number): void {
		const total = this.rows.length + this.footerRows.length;
		if (!total) {
			return;
		}
		let index = this.active;
		for (let step = 0; step < total; step++) {
			index = index < 0 ? (delta > 0 ? 0 : total - 1) : (index + delta + total) % total;
			if (this.isNavigable(index)) {
				this.setActive(index, true);
				this.closeFlyout();
				return;
			}
		}
	}

	private activeItem(): IVoltMenuItem<T> | undefined {
		if (this.active < 0) {
			return undefined;
		}
		if (this.active < this.rows.length) {
			const row = this.rows[this.active];
			return row?.kind === 'item' ? row.item : undefined;
		}
		return this.footerRows[this.active - this.rows.length]?.item;
	}

	private activeElement(): HTMLElement | undefined {
		if (this.active >= this.rows.length) {
			return this.footerRows[this.active - this.rows.length]?.element;
		}
		return this.list.getHTMLElement().querySelector<HTMLElement>(`.monaco-list-row[data-index="${this.active}"]`) ?? undefined;
	}

	private onKeyDown(e: KeyboardEvent): void {
		// Keys typed in a flyout are the flyout's.
		if (!this.root.contains(e.target as Node)) {
			return;
		}
		const event = new StandardKeyboardEvent(e);
		if (this.prompting) {
			// ↓ or Tab steps from the field onto the destination row, ↑ or Shift+Tab back.
			const destination = this.rows.findIndex(row => row.kind === 'destination');
			const onDestination = destination >= 0 && this.active === destination;
			if (event.keyCode === KeyCode.Enter) {
				void (onDestination ? this.changeDestination() : this.submitPrompt());
			} else if (event.keyCode === KeyCode.Escape) {
				this.endPrompt();
			} else if (destination >= 0 && (event.equals(KeyCode.DownArrow) || event.equals(KeyCode.Tab))) {
				this.setActive(destination, true);
			} else if (onDestination && (event.equals(KeyCode.UpArrow) || event.equals(KeyMod.Shift | KeyCode.Tab))) {
				this.setActive(-1, false);
			} else {
				return;
			}
			EventHelper.stop(e, true);
			return;
		}
		switch (event.keyCode) {
			case KeyCode.DownArrow:
				this.move(1);
				break;
			case KeyCode.UpArrow:
				this.move(-1);
				break;
			case KeyCode.PageDown:
				for (let i = 0; i < 8; i++) {
					this.move(1);
				}
				break;
			case KeyCode.PageUp:
				for (let i = 0; i < 8; i++) {
					this.move(-1);
				}
				break;
			case KeyCode.RightArrow: {
				const item = this.activeItem();
				const caretAtEnd = !this.input || this.input.inputElement.selectionStart === this.input.value.length;
				if (!item?.submenu || !caretAtEnd) {
					return;
				}
				this.openFlyout(item, true);
				break;
			}
			case KeyCode.LeftArrow:
				if (!this.context.back || (this.input && this.input.value)) {
					return;
				}
				this.context.back();
				break;
			case KeyCode.Enter: {
				const item = this.activeItem();
				if (item) {
					void this.pick(item);
				}
				break;
			}
			case KeyCode.Escape:
				if (this.input?.value) {
					this.input.value = '';
				} else if (this.context.back) {
					this.context.back();
				} else {
					this.context.hide();
				}
				break;
			case KeyCode.Tab:
				this.move(event.shiftKey ? -1 : 1);
				break;
			default:
				if (event.equals(KeyMod.CtrlCmd | KeyCode.KeyF) && this.input) {
					this.input.focus();
					this.input.select();
					break;
				}
				return;
		}
		EventHelper.stop(e, true);
	}

	private toggleSection(id: string): void {
		if (this.expanded.has(id)) {
			this.expanded.delete(id);
		} else {
			this.expanded.add(id);
		}
		this.render();
	}

	private async pick(item: IVoltMenuItem<T>): Promise<void> {
		if (item.disabled) {
			return;
		}
		if (item.submenu) {
			this.openFlyout(item, true);
			return;
		}
		if (item.prompt) {
			if (this.context.prompt) {
				this.context.prompt(item.prompt);
			} else {
				this.startPrompt(item.prompt);
			}
			return;
		}
		if (!item.keepOpen) {
			this.context.hide();
		}
		await this.context.pick(item);
	}

	// ---- Flyouts --------------------------------------------------------------------------

	/** Hovering a row opens its flyout (or closes another one) after a short pause. */
	private hoverFlyout(): void {
		if (this.flyoutTimer) {
			clearTimeout(this.flyoutTimer);
		}
		const item = this.activeItem();
		if (item === this.flyoutItem) {
			return;
		}
		this.flyoutTimer = setTimeout(() => {
			this.flyoutTimer = undefined;
			if (item?.submenu) {
				this.openFlyout(item, false);
			} else {
				this.closeFlyout();
			}
		}, FLYOUT_DELAY_MS);
	}

	private openFlyout(item: IVoltMenuItem<T>, focus: boolean): void {
		const submenu = item.submenu;
		const row = this.activeElement();
		if (!submenu || !row) {
			return;
		}
		if (this.flyoutItem === item && this.flyoutWidget) {
			if (focus) {
				this.flyoutWidget.focus();
			}
			return;
		}
		this.closeFlyout();
		this.flyoutItem = item;
		this.flyoutRow = row;
		row.classList.add('flyout-open');
		const store = new DisposableStore();
		const host = append(this.host, $('.volt-menu-flyout'));
		store.add(toDisposable(() => {
			host.remove();
			this.flyoutRow?.classList.remove('flyout-open');
			this.flyoutRow = undefined;
			this.flyoutWidget = undefined;
		}));
		const widget = store.add(new VoltMenuWidget<T>(host, submenu, {
			hide: this.context.hide,
			relayout: () => this.placeFlyout(host, this.flyoutRow ?? row),
			pick: this.context.pick,
			className: submenu.className,
			ariaLabel: item.label,
			idle: !focus,
			sheet: this.context.sheet,
			room: this.context.sheet ? this.context.room : undefined,
			back: () => {
				this.closeFlyout();
				this.focus();
			},
			prompt: prompt => {
				this.closeFlyout();
				this.startPrompt(prompt);
			},
		}));
		this.flyoutWidget = widget;
		this.flyout.value = store;
		this.placeFlyout(host, row);
		if (!focus) {
			// A hover-opened flyout leaves focus in this menu's search field.
			scheduleAtNextAnimationFrame(getWindow(this.root), () => this.focus());
		}
	}

	private closeFlyout(): void {
		if (this.flyoutTimer) {
			clearTimeout(this.flyoutTimer);
			this.flyoutTimer = undefined;
		}
		this.flyoutItem = undefined;
		this.flyout.clear();
		if (this.context.sheet) {
			this.host.style.minHeight = '';
		}
	}

	/** Beside the row, 4px clear of this menu as the agent list's filter menu does; flipped to the left, or over the menu, when the window is too narrow. */
	private placeFlyout(host: HTMLElement, row: HTMLElement): void {
		if (this.context.sheet) {
			// Over the whole sheet (voltMenu.css `.in-sheet > .volt-menu-flyout`), which grows to hold it.
			this.flyoutWidget?.fit();
			const menu = host.firstElementChild;
			this.host.style.minHeight = isHTMLElement(menu) && menu.offsetHeight ? `${menu.offsetHeight}px` : '';
			this.context.relayout();
			return;
		}
		const hostRect = this.host.getBoundingClientRect();
		const menuRect = this.root.getBoundingClientRect();
		const rowRect = row.getBoundingClientRect();
		const menu = host.firstElementChild;
		const width = isHTMLElement(menu) ? menu.offsetWidth : 0;
		const height = isHTMLElement(menu) ? menu.offsetHeight : 0;
		const win = getWindow(this.root);
		// Right of the menu, else left of it; with no room on either side, inside the window over the menu.
		const right = menuRect.right + 4;
		let left = right;
		if (right + width > win.innerWidth - 8) {
			left = menuRect.left - width - 4 >= 8 ? menuRect.left - width - 4 : Math.max(8, win.innerWidth - 8 - width);
		}
		const top = Math.max(8, Math.min(rowRect.top - 1, win.innerHeight - height - 8));
		host.style.left = `${left - hostRect.left}px`;
		host.style.top = `${top - hostRect.top}px`;
	}

	// ---- Prompt ---------------------------------------------------------------------------

	private startPrompt(prompt: IVoltMenuPrompt): void {
		const input = this.input;
		if (!input) {
			return;
		}
		this.closeFlyout();
		const initial = prompt.useQuery ? this.query : '';
		this.prompting = { prompt, submitting: false };
		this.root.classList.add('prompting');
		this.footerHost.classList.add('hidden');
		input.setPlaceHolder(prompt.placeholder);
		input.inputElement.setAttribute('aria-label', prompt.placeholder);
		input.value = initial;
		this.renderPrompt();
		input.focus();
	}

	private renderPrompt(): void {
		const prompting = this.prompting;
		if (!prompting) {
			return;
		}
		const value = this.input?.value.trim() ?? '';
		const problem = prompting.error ?? (value ? prompting.prompt.validate?.(value) : undefined);
		const text = problem
			?? (prompting.submitting ? localize('voltMenu.working', "Working...") : undefined)
			?? prompting.prompt.hint
			?? localize('voltMenu.promptHint', "Press Enter to confirm or Escape to cancel");
		const rows: Row<T>[] = [{ kind: 'message', id: 'prompt', text, error: !!problem }];
		const destination = prompting.prompt.destination;
		if (destination) {
			rows.push({ kind: 'destination', id: 'destination', destination, label: destination.label() });
		}
		this.showRows(rows);
		this.setActive(-1, false);
		scheduleAtNextAnimationFrame(getWindow(this.root), () => this.context.relayout());
	}

	/** Runs the prompt's destination change with the menu set aside, then picks up the prompt where it was. */
	private async changeDestination(): Promise<void> {
		const prompting = this.prompting;
		const destination = prompting?.prompt.destination;
		if (!prompting || !destination || prompting.submitting || prompting.changing) {
			return;
		}
		prompting.changing = true;
		prompting.error = undefined;
		try {
			await (this.context.setAside ?? (run => run()))(() => destination.change());
		} catch (err) {
			prompting.error = err instanceof Error ? err.message : String(err);
		} finally {
			prompting.changing = false;
		}
		if (this._store.isDisposed || this.prompting !== prompting) {
			return;
		}
		this.renderPrompt();
		this.input?.focus();
	}

	private async submitPrompt(): Promise<void> {
		const prompting = this.prompting;
		const value = this.input?.value.trim() ?? '';
		if (!prompting || prompting.submitting || prompting.changing || !value || prompting.prompt.validate?.(value)) {
			return;
		}
		prompting.submitting = true;
		this.renderPrompt();
		try {
			await prompting.prompt.onSubmit(value);
		} catch (err) {
			if (this.prompting === prompting) {
				prompting.submitting = false;
				prompting.error = err instanceof Error ? err.message : String(err);
				this.renderPrompt();
			}
			return;
		}
		this.context.hide();
	}

	private endPrompt(): void {
		const input = this.input;
		if (!this.prompting || !input) {
			return;
		}
		this.prompting = undefined;
		this.root.classList.remove('prompting');
		this.footerHost.classList.toggle('hidden', !this.footerRows.length);
		const placeholder = this.options.search?.placeholder ?? '';
		input.setPlaceHolder(placeholder);
		input.inputElement.setAttribute('aria-label', this.options.search?.ariaLabel ?? placeholder);
		input.value = '';
		this.render();
	}
}

let coarse: boolean | undefined;

/** Whether rows are sized for a finger: the primary pointer is one (read once), or the window is phone-sized. */
function coarsePointer(): boolean {
	return isVoltCompact() || (coarse ??= !!globalThis.matchMedia?.('(pointer: coarse)').matches);
}

/** `segmented`: the menu is in a phone's sheet, its rows segments of their groups. */
function rowHeight<T>(row: Row<T>, segmented: boolean): number {
	if (segmented) {
		switch (row.kind) {
			case 'header': return SHEET_HEADER_HEIGHT;
			case 'separator': return SHEET_SEPARATOR_HEIGHT;
			case 'item': return segmentRowHeight(row.item.subtitle ? VOLT_SEGMENT_ROW_TWO_LINE : VOLT_SEGMENT_ROW);
			case 'destination': return segmentRowHeight();
			default: return SHEET_MESSAGE_HEIGHT;
		}
	}
	const extra = coarsePointer() ? COARSE_ROW_EXTRA : 0;
	switch (row.kind) {
		case 'header': return HEADER_HEIGHT;
		case 'separator': return SEPARATOR_HEIGHT;
		case 'item': return (row.item.subtitle ? TWO_LINE_ROW_HEIGHT : ROW_HEIGHT) + extra;
		default: return ROW_HEIGHT + extra;
	}
}

/** Where a row stands in its group of segments; none outside a phone's sheet and for a row that is no segment. */
type SegmentOf<T> = (row: Row<T>) => VoltSegmentPosition | undefined;

class RowDelegate<T> implements IListVirtualDelegate<Row<T>> {
	constructor(private readonly segmented: boolean) { }
	getHeight(row: Row<T>): number {
		return rowHeight(row, this.segmented);
	}
	getTemplateId(row: Row<T>): string {
		return row.kind;
	}
}

class ItemRenderer<T> implements IListRenderer<Row<T>, HTMLElement> {
	readonly templateId = 'item';

	constructor(private readonly segmentOf: SegmentOf<T>) { }

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-menu-row.volt-menu-item'));
	}

	renderElement(row: Row<T>, _index: number, element: HTMLElement): void {
		if (row.kind !== 'item') {
			return;
		}
		clearNode(element);
		setVoltSegment(element, this.segmentOf(row));
		element.classList.toggle('disabled', !!row.item.disabled);
		element.classList.toggle('checked', !!row.item.checked);
		// Rows are reused: drop the classes the previous item added.
		if (element.dataset.itemClass) {
			element.classList.remove(...element.dataset.itemClass.split(' '));
			delete element.dataset.itemClass;
		}
		if (row.item.className) {
			element.classList.add(...row.item.className.split(' '));
			element.dataset.itemClass = row.item.className;
		}
		renderItem(element, row.item, row.matches);
	}

	disposeTemplate(element: HTMLElement): void {
		disposeRowLabel(element);
	}
}

/** Each row's label (a disposable widget): replaced when the row is drawn again, disposed with the row. */
const rowLabels = new WeakMap<HTMLElement, IDisposable>();

function disposeRowLabel(host: HTMLElement): void {
	rowLabels.get(host)?.dispose();
	rowLabels.delete(host);
}

function renderItem<T>(host: HTMLElement, item: IVoltMenuItem<T>, matches: IMatch[] | undefined): void {
	const icon = append(host, $('span.volt-menu-icon'));
	if (item.busy) {
		icon.appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
	} else if (typeof item.icon === 'function') {
		icon.appendChild(item.icon());
	} else if (item.icon) {
		icon.appendChild(renderIcon(item.icon));
	} else {
		icon.classList.add('empty');
	}
	host.classList.toggle('two-line', !!item.subtitle);
	// Two-line rows stack the label line over the subtitle; one-line rows lay it out in the row.
	const text = item.subtitle ? append(host, $('span.volt-menu-text')) : undefined;
	const line = text ? append(text, $('span.volt-menu-line')) : host;
	disposeRowLabel(host);
	const label = new HighlightedLabel(append(line, $('span.volt-menu-label')));
	rowLabels.set(host, label);
	label.set(item.label, matches);
	if (item.description) {
		// Marked left-to-right so a path keeps its slashes in place while it ellipsizes on the left.
		append(line, $('span.volt-menu-description')).textContent = `\u200e${item.description}\u200e`;
	}
	if (item.stats && (item.stats.additions > 0 || item.stats.deletions > 0)) {
		const stats = append(line, $('span.volt-menu-stats'));
		if (item.stats.additions > 0) {
			append(stats, $('span.add')).textContent = `+${item.stats.additions}`;
		}
		if (item.stats.deletions > 0) {
			append(stats, $('span.del')).textContent = `-${item.stats.deletions}`;
		}
	}
	if (item.load) {
		const load = append(line, $('span.volt-menu-load'));
		load.title = localize('voltMenu.load', "CPU {0}%, memory {1}%", Math.round(item.load.cpu * 100), Math.round(item.load.memory * 100));
		for (const [name, level] of [['cpu', item.load.cpu], ['memory', item.load.memory]] as const) {
			const bar = append(load, $(`span.volt-menu-load-bar.${name}`));
			append(bar, $('span.volt-menu-load-fill')).style.width = `${Math.round(Math.min(1, Math.max(0, level)) * 100)}%`;
		}
	}
	if (item.detail) {
		append(line, $('span.volt-menu-detail')).textContent = item.detail;
	}
	if (text) {
		const subtitle = append(text, $('span.volt-menu-subtitle'));
		subtitle.textContent = item.subtitle!;
		// Cut short in a narrow menu: the whole line is a hover away.
		subtitle.title = item.subtitle!;
	} else {
		append(host, $('span.volt-menu-spacer'));
	}
	if (item.keybinding) {
		append(host, $('span.volt-menu-keybinding')).textContent = item.keybinding;
	}
	if (item.badge) {
		append(host, $('span.volt-menu-badge')).textContent = item.badge;
	}
	const renderAction = () => {
		if (item.action) {
			// A span, not a button: the row is the list's, and its click handler tells the two apart.
			const action = append(host, $('span.volt-menu-action'));
			action.setAttribute('role', 'button');
			action.setAttribute('aria-label', item.action.tooltip);
			action.title = item.action.tooltip;
			action.appendChild(renderIcon(item.action.icon));
		}
	};
	// A row's check sits before its action, so the actions stay in one column down the list.
	const checkFirst = !!item.action && !!item.checked && !item.submenu;
	if (!checkFirst) {
		renderAction();
	}
	const trailing = item.submenu ? Codicon.chevronRight : item.checked ? Codicon.check : item.trailingIcon;
	if (trailing) {
		const glyph = append(host, $('span.volt-menu-trailing'));
		glyph.appendChild(typeof trailing === 'function' ? trailing() : renderIcon(trailing));
		glyph.classList.toggle('on-hover', !!item.trailingOnHover && !item.submenu && !item.checked);
	}
	if (checkFirst) {
		renderAction();
	}
	host.title = item.tooltip ?? '';
}

class HeaderRenderer<T> implements IListRenderer<Row<T>, HTMLElement> {
	readonly templateId = 'header';

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-menu-header'));
	}

	renderElement(row: Row<T>, _index: number, element: HTMLElement): void {
		if (row.kind !== 'header') {
			return;
		}
		clearNode(element);
		append(element, $('span.title')).textContent = row.title;
		element.classList.toggle('collapsible', row.collapsible);
		if (row.collapsible) {
			element.appendChild(renderIcon(row.collapsed ? Codicon.chevronRight : Codicon.chevronDown)).classList.add('chevron');
		}
	}

	disposeTemplate(): void { }
}

class SeparatorRenderer<T> implements IListRenderer<Row<T>, HTMLElement> {
	readonly templateId = 'separator';

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-menu-separator'));
	}

	renderElement(): void { }

	disposeTemplate(): void { }
}

/** A prompt's destination: its icon and value, and "Change" at the end. */
class DestinationRenderer<T> implements IListRenderer<Row<T>, HTMLElement> {
	readonly templateId = 'destination';

	constructor(private readonly segmentOf: SegmentOf<T>) { }

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-menu-row.volt-menu-item.volt-menu-destination'));
	}

	renderElement(row: Row<T>, _index: number, element: HTMLElement): void {
		if (row.kind !== 'destination') {
			return;
		}
		clearNode(element);
		setVoltSegment(element, this.segmentOf(row));
		renderItem(element, {
			id: row.id,
			// Marked left-to-right so a long path keeps its slashes while it ellipsizes on the left.
			label: `\u200e${row.label}\u200e`,
			icon: row.destination.icon ?? Codicon.folder,
			keybinding: localize('voltMenu.change', "Change"),
			tooltip: row.destination.tooltip,
			data: undefined,
		}, undefined);
	}

	disposeTemplate(element: HTMLElement): void {
		disposeRowLabel(element);
	}
}

class MessageRenderer<T> implements IListRenderer<Row<T>, HTMLElement> {
	readonly templateId = 'message';

	renderTemplate(container: HTMLElement): HTMLElement {
		return append(container, $('.volt-menu-message'));
	}

	renderElement(row: Row<T>, _index: number, element: HTMLElement): void {
		element.textContent = row.kind === 'message' ? row.text : '';
		element.title = element.textContent;
		element.classList.toggle('error', row.kind === 'message' && !!row.error);
	}

	disposeTemplate(): void { }
}
