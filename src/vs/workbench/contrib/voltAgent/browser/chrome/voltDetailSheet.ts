/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A detail view for a phone's bottom sheet: one big figure with a line under it, a thin bar of
// what makes it up, a row of equal action tiles (an icon over a label), then label and value
// rows. What a chip's popover or hover card becomes on a phone, where one thing shows at a time.
// A tile whose action takes time shows its progress in itself (voltAsyncButton.ts).

import '../media/voltDetailSheet.css';
import { $, addDisposableListener, append, isHTMLElement } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { VoltAsyncButton } from '../../../../../base/browser/ui/voltMobile/voltAsyncButton.js';
import { voltOpensKeyboard } from '../../../../../base/browser/ui/voltMobile/voltFocusGuard.js';
import { IVoltSheetOptions, VoltSheet } from '../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { isVoltTouch } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';

export interface IVoltDetailTile {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon | (() => Element);
	readonly disabled?: boolean;
	/** Why the tile is disabled: the line under the tiles says so. */
	readonly disabledReason?: string;
	/** A toggle that is on. */
	readonly active?: boolean;
	/**
	 * Runs on a tap. With `progress` the tile shows a spinner while the returned promise is
	 * pending, then a check, or shakes with the error; resolving to `false` ends it with neither.
	 */
	readonly run: () => Promise<unknown> | unknown;
	/** The action takes time and can fail: the tile carries its progress. Navigation tiles leave it off. */
	readonly progress?: boolean;
	/** Close the sheet once the action is done (after the check, for a tile with `progress`). */
	readonly closeWhenDone?: boolean;
}

export interface IVoltDetailRow {
	readonly label: string;
	readonly value: string;
	/** A colour dot before the label (the bar's segment it names). */
	readonly swatch?: string;
	/** A class on the dot instead of a colour, for swatches a stylesheet paints. */
	readonly swatchClass?: string;
}

export interface IVoltDetailSection {
	readonly title?: string;
	readonly rows: readonly IVoltDetailRow[];
}

export interface IVoltDetailSegment {
	readonly label: string;
	/** Its share of the bar, in any unit. */
	readonly weight: number;
	readonly color?: string;
	readonly className?: string;
}

export interface IVoltDetailModel {
	/** The big figure: "49%", "$1.24". */
	readonly hero: string;
	/** `text`: the figure is a name (a branch), set smaller and allowed a second line. Defaults to `figure`. */
	readonly heroKind?: 'figure' | 'text';
	/** The line under it: "98K of 200K tokens". */
	readonly caption?: string;
	readonly tone?: 'warn' | 'critical';
	readonly segments?: readonly IVoltDetailSegment[];
	/** Room left in the bar after the segments (the unused part of a window), in the segments' unit. */
	readonly segmentsRest?: number;
	readonly tiles?: readonly IVoltDetailTile[];
	readonly sections?: readonly IVoltDetailSection[];
	readonly footnote?: string;
}

interface ITileView {
	readonly element: HTMLButtonElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly store: DisposableStore;
	readonly async: VoltAsyncButton | undefined;
	tile: IVoltDetailTile;
}

export class VoltDetailView extends Disposable {

	readonly element: HTMLElement;
	/** After the rows: what a sheet adds of its own (a list of turns). */
	readonly extra: HTMLElement;

	private readonly hero: HTMLElement;
	private readonly caption: HTMLElement;
	private readonly bar: HTMLElement;
	private readonly tiles: HTMLElement;
	private readonly tileNote: HTMLElement;
	private readonly sections: HTMLElement;
	private readonly footnote: HTMLElement;
	private readonly tileViews = new Map<string, ITileView>();
	private tileOrder = '';

	constructor(parent: HTMLElement, private readonly close: () => void) {
		super();
		this.element = append(parent, $('.volt-detail'));
		const head = append(this.element, $('.volt-detail-hero'));
		this.hero = append(head, $('.volt-detail-hero-value'));
		this.caption = append(head, $('.volt-detail-hero-caption'));
		this.bar = append(this.element, $('.volt-detail-bar'));
		this.bar.setAttribute('role', 'img');
		this.tiles = append(this.element, $('.volt-detail-tiles'));
		this.tileNote = append(this.element, $('.volt-detail-tile-note'));
		this.tileNote.setAttribute('role', 'status');
		this.sections = append(this.element, $('.volt-detail-sections'));
		this.extra = append(this.element, $('.volt-detail-extra'));
		this.footnote = append(this.element, $('.volt-detail-footnote'));
		this._register({ dispose: () => this.disposeTiles() });
	}

	update(model: IVoltDetailModel): void {
		this.hero.textContent = model.hero;
		this.hero.classList.toggle('text', model.heroKind === 'text');
		this.hero.classList.toggle('warn', model.tone === 'warn');
		this.hero.classList.toggle('critical', model.tone === 'critical');
		this.caption.textContent = model.caption ?? '';
		this.caption.hidden = !model.caption;

		this.renderBar(model);
		this.renderTiles(model.tiles ?? []);

		this.sections.replaceChildren();
		for (const section of model.sections ?? []) {
			if (!section.rows.length) {
				continue;
			}
			const block = append(this.sections, $('.volt-detail-section'));
			if (section.title) {
				append(block, $('.volt-detail-section-title')).textContent = section.title;
			}
			// On a phone the rows are the segments of one group (voltMobile.css, "Segmented lists").
			const list = append(block, $('dl.volt-detail-rows.volt-seg-group'));
			for (const row of section.rows) {
				const el = append(list, $('.volt-detail-row'));
				const label = append(el, $('dt'));
				if (row.swatch || row.swatchClass) {
					const swatch = append(label, $('span.volt-detail-swatch'));
					swatch.setAttribute('aria-hidden', 'true');
					if (row.swatchClass) {
						swatch.classList.add(row.swatchClass);
					}
					if (row.swatch) {
						swatch.style.background = row.swatch;
					}
				}
				append(label, $('span')).textContent = row.label;
				append(el, $('dd')).textContent = row.value;
			}
		}
		this.footnote.textContent = model.footnote ?? '';
		this.footnote.hidden = !model.footnote;
	}

	private renderBar(model: IVoltDetailModel): void {
		const segments = (model.segments ?? []).filter(segment => segment.weight > 0);
		const rest = Math.max(0, model.segmentsRest ?? 0);
		this.bar.hidden = !segments.length && !rest;
		this.bar.replaceChildren();
		for (const segment of segments) {
			const el = append(this.bar, $('span.volt-detail-bar-segment'));
			if (segment.className) {
				el.classList.add(segment.className);
			}
			if (segment.color) {
				el.style.background = segment.color;
			}
			el.style.flexGrow = String(segment.weight);
		}
		if (rest > 0 || !segments.length) {
			append(this.bar, $('span.volt-detail-bar-segment.rest')).style.flexGrow = String(Math.max(rest, 1));
		}
		this.bar.setAttribute('aria-label', segments.map(segment => segment.label).join(', '));
	}

	/**
	 * Tiles are kept across updates while their ids stay the same: a tile mid-action keeps its
	 * spinner when the figures around it change.
	 */
	private renderTiles(tiles: readonly IVoltDetailTile[]): void {
		const order = tiles.map(tile => `${tile.id}:${tile.progress ? 1 : 0}`).join('|');
		if (order !== this.tileOrder) {
			this.disposeTiles();
			this.tiles.replaceChildren();
			this.tileOrder = order;
			for (const tile of tiles) {
				this.tileViews.set(tile.id, this.createTile(tile));
			}
		}
		this.tiles.hidden = tiles.length === 0;
		this.tiles.style.gridTemplateColumns = `repeat(${Math.max(1, tiles.length)}, minmax(0, 1fr))`;
		let note: string | undefined;
		for (const tile of tiles) {
			const view = this.tileViews.get(tile.id);
			if (!view) {
				continue;
			}
			view.tile = tile;
			view.label.textContent = tile.label;
			view.icon.replaceChildren(ThemeIcon.isThemeIcon(tile.icon) ? renderIcon(tile.icon) : tile.icon());
			view.element.classList.toggle('active', !!tile.active);
			if (tile.active !== undefined) {
				view.element.setAttribute('aria-pressed', String(tile.active));
			} else {
				view.element.removeAttribute('aria-pressed');
			}
			// A tile at work is not disabled by the state its own action caused (Compact now while compacting).
			const working = view.async && view.async.state !== 'idle';
			const disabled = !!tile.disabled && !working;
			view.element.classList.toggle('disabled', disabled);
			if (!working) {
				if (disabled) {
					view.element.setAttribute('aria-disabled', 'true');
				} else {
					view.element.removeAttribute('aria-disabled');
				}
			}
			if (disabled && tile.disabledReason && !note) {
				note = tile.disabledReason;
			}
		}
		this.tileNote.textContent = note ?? '';
		this.tileNote.hidden = !note;
	}

	private createTile(tile: IVoltDetailTile): ITileView {
		const store = new DisposableStore();
		const element = append(this.tiles, $('button.volt-detail-tile')) as HTMLButtonElement;
		element.type = 'button';
		const icon = append(element, $('span.volt-detail-tile-icon'));
		icon.setAttribute('aria-hidden', 'true');
		const label = append(element, $('span.volt-detail-tile-label'));
		const view: ITileView = {
			element, icon, label, store, tile,
			async: tile.progress ? store.add(new VoltAsyncButton(element, {
				bindClick: false,
				run: async () => {
					const result = await view.tile.run();
					return result;
				},
			})) : undefined,
		};
		if (view.async) {
			store.add(view.async.onDidSucceed(() => {
				if (view.tile.closeWhenDone) {
					this.close();
				}
			}));
		}
		store.add(addDisposableListener(element, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			const current = view.tile;
			if (current.disabled && (!view.async || view.async.state === 'idle')) {
				return;
			}
			if (view.async) {
				void view.async.trigger();
				return;
			}
			void Promise.resolve(current.run()).then(() => {
				if (current.closeWhenDone) {
					this.close();
				}
			}, () => undefined);
		}));
		return view;
	}

	private disposeTiles(): void {
		for (const view of this.tileViews.values()) {
			view.store.dispose();
		}
		this.tileViews.clear();
		this.tileOrder = '';
	}
}

export interface IVoltDetailSheetOptions extends Pick<IVoltSheetOptions, 'ariaLabel' | 'title' | 'back' | 'restoreFocus'> {
	/** Any element inside the workbench: the sheet mounts on the workbench it belongs to. */
	readonly anchor: HTMLElement;
	readonly className?: string;
}

export interface IVoltDetailSheet extends IDisposable {
	readonly sheet: VoltSheet;
	readonly view: VoltDetailView;
	readonly onDidHide: Event<void>;
	update(model: IVoltDetailModel): void;
	/** Sizes the sheet to its content again after the caller changed it. Waits out a drag: a finger on the sheet owns its size. */
	relayout(animate?: boolean): void;
	hide(): void;
}

/** The workbench `anchor` sits in, where a sheet mounts so the theme's variables reach it. */
export function voltSheetContainer(anchor: HTMLElement): HTMLElement {
	const workbench = anchor.closest('.monaco-workbench');
	return isHTMLElement(workbench) ? workbench : anchor.ownerDocument.body;
}

/**
 * Whether a sheet opened now may give focus back to what has it when it closes. Not to a text
 * field on a touch screen: the sheet took the keyboard down, and closing it must not bring the
 * keyboard back up over the page; the field gets focus again when the person taps it.
 */
export function voltSheetRestoresFocus(anchor: HTMLElement): boolean {
	const active = anchor.ownerDocument.activeElement;
	return !(isVoltTouch() && isHTMLElement(active) && voltOpensKeyboard(active));
}

/**
 * Opens a detail view in a bottom sheet. The caller owns the returned handle: disposing it removes
 * the sheet at once; `hide` slides it away (and `onDidHide` says when it is gone).
 */
export function openVoltDetailSheet(options: IVoltDetailSheetOptions, model: IVoltDetailModel): IVoltDetailSheet {
	const store = new DisposableStore();
	const sheet = new VoltSheet({
		container: voltSheetContainer(options.anchor),
		ariaLabel: options.ariaLabel,
		title: options.title,
		className: `volt-detail-sheet${options.className ? ` ${options.className}` : ''}`,
		detents: ['content', 'large'],
		...(options.back ? { back: options.back } : {}),
		restoreFocus: options.restoreFocus ?? voltSheetRestoresFocus(options.anchor),
	});
	// Hidden before it is disposed, so its place among the open surfaces (the system Back) is given up.
	store.add({ dispose: () => sheet.hide() });
	store.add(sheet);
	const view = store.add(new VoltDetailView(sheet.body, () => sheet.hide()));
	view.update(model);
	sheet.show();
	const relayout = (animate = true) => {
		if (!sheet.element.classList.contains('dragging')) {
			sheet.layout(animate);
		}
	};
	return {
		sheet,
		view,
		onDidHide: sheet.onDidHide,
		relayout,
		update: next => {
			view.update(next);
			relayout();
		},
		hide: () => sheet.hide(),
		dispose: () => store.dispose(),
	};
}
