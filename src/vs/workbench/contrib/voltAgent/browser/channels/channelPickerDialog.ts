/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentCustomize.css';
import './channelConnectDialog.css';
import { $, addDisposableListener, append, clearNode, getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IVoltChannelCatalogEntry, IVoltChannelsService, IVoltChannelsState } from '../../../../../platform/voltChannels/common/voltChannelsService.js';
import { renderChannelIcon } from './channelBrandIcons.js';
import { ChannelConnectDialog, renderChannelPills } from './channelConnectDialog.js';
import { CHANNEL_GROUPS, channelGroup, channelGroupLabel, channelMatches, channelPills, channelStatus } from './channelModel.js';

interface ICard {
	readonly entry: IVoltChannelCatalogEntry;
	readonly element: HTMLElement;
}

/**
 * Every chat app, grouped and searchable, as cards with their logos. Choosing one opens its form in
 * the same overlay, with a way back here. `choose` says whether the app may open: the flows tell
 * the user why one cannot.
 */
export class ChannelPickerDialog extends Disposable {

	private readonly overlay: HTMLElement;
	private readonly dialog: HTMLElement;
	private readonly search: HTMLInputElement;
	private readonly list: HTMLElement;
	private readonly form = this._register(new MutableDisposable<ChannelConnectDialog>());
	private cards: ICard[] = [];
	private active: string | undefined;
	private reads = 0;
	private readonly previousFocus = getActiveElement();

	constructor(
		host: HTMLElement,
		private readonly catalog: readonly IVoltChannelCatalogEntry[],
		private state: IVoltChannelsState,
		private readonly choose: (entry: IVoltChannelCatalogEntry) => boolean,
		@IVoltChannelsService private readonly channels: IVoltChannelsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.overlay = append(host, $('.volt-customize-dialog-overlay'));
		this._register(toDisposable(() => {
			this.overlay.remove();
			if (isHTMLElement(this.previousFocus) && this.previousFocus.isConnected) {
				this.previousFocus.focus();
			}
		}));
		this.dialog = append(this.overlay, $('.volt-customize-dialog.volt-channel-dialog.volt-channel-picker'));
		this.dialog.setAttribute('role', 'dialog');
		this.dialog.setAttribute('aria-modal', 'true');
		const titleText = localize('voltChannels.pickerTitle', "Connect a chat app");
		this.dialog.setAttribute('aria-label', titleText);
		this.dialog.tabIndex = -1;

		const header = append(this.dialog, $('.volt-channel-picker-header'));
		append(header, $('.volt-customize-dialog-title')).textContent = titleText;
		append(header, $('.volt-channel-dialog-description')).textContent = localize('voltChannels.pickerSubtitle', "Start and steer chats from your phone or your team's chat. Volt keeps running on this computer.");
		const searchRow = append(header, $('.volt-channel-search'));
		append(searchRow, $(ThemeIcon.asCSSSelector(Codicon.search))).setAttribute('aria-hidden', 'true');
		this.search = append(searchRow, $('input.volt-customize-dialog-input')) as HTMLInputElement;
		this.search.type = 'search';
		this.search.spellcheck = false;
		this.search.placeholder = localize('voltChannels.searchApps', "Search chat apps");
		this.search.setAttribute('aria-label', localize('voltChannels.searchApps', "Search chat apps"));
		this._register(addDisposableListener(this.search, 'input', () => {
			this.active = undefined;
			this.renderCards();
		}));

		this.list = append(this.dialog, $('.volt-channel-picker-list'));
		this.list.setAttribute('role', 'listbox');
		this.list.setAttribute('aria-label', titleText);

		this._register(addDisposableListener(this.dialog, 'keydown', e => this.onKeyDown(e)));
		this._register(addDisposableListener(this.overlay, 'mousedown', e => {
			if (e.target === this.overlay && !this.form.value) {
				e.preventDefault();
				this.dispose();
			}
		}));
		this._register(channels.onDidChange(() => void this.refresh()));
		this.renderCards();
		this.search.focus();
	}

	private async refresh(): Promise<void> {
		const read = ++this.reads;
		const state = await this.channels.getState().catch(() => undefined);
		if (state && read === this.reads && !this._store.isDisposed) {
			this.state = state;
			this.renderCards();
		}
	}

	private renderCards(): void {
		const hadFocus = this.list.contains(getActiveElement());
		clearNode(this.list);
		this.cards = [];
		const query = this.search.value;
		for (const group of CHANNEL_GROUPS) {
			const entries = this.catalog.filter(entry => channelGroup(entry, this.state.connections) === group && channelMatches(entry, query));
			if (!entries.length) {
				continue;
			}
			const section = append(this.list, $('.volt-channel-picker-group'));
			section.setAttribute('role', 'group');
			const label = append(section, $('.volt-channel-picker-group-label'));
			append(label, $('span')).textContent = channelGroupLabel(group);
			append(label, $('span.count')).textContent = String(entries.length);
			section.setAttribute('aria-label', channelGroupLabel(group));
			const grid = append(section, $('.volt-channel-picker-grid'));
			for (const entry of entries) {
				this.cards.push({ entry, element: this.renderCard(grid, entry) });
			}
		}
		if (!this.cards.length) {
			const empty = append(this.list, $('.volt-channel-picker-empty'));
			append(empty, $(ThemeIcon.asCSSSelector(Codicon.search))).setAttribute('aria-hidden', 'true');
			append(empty, $('span')).textContent = localize('voltChannels.noMatch', "No chat app matches \"{0}\".", query.trim());
		}
		this.setActive(this.cards.find(card => card.entry.kind === this.active) ?? this.cards[0], hadFocus);
	}

	private renderCard(parent: HTMLElement, entry: IVoltChannelCatalogEntry): HTMLElement {
		const card = append(parent, $('.volt-channel-card'));
		card.setAttribute('role', 'option');
		card.tabIndex = -1;
		card.classList.toggle('unavailable', !!entry.unavailable);
		card.setAttribute('aria-label', entry.label);
		card.setAttribute('aria-description', entry.unavailable ?? entry.description);
		renderChannelIcon(card, entry.kind);
		const words = append(card, $('.volt-channel-card-words'));
		const top = append(words, $('.volt-channel-card-top'));
		append(top, $('span.volt-channel-card-name')).textContent = entry.label;
		const connection = this.state.connections.find(({ kind }) => kind === entry.kind);
		const pills = append(words, $('.volt-channel-pills'));
		if (connection) {
			const status = channelStatus(connection);
			const pill = append(pills, $(`span.volt-channel-pill.status.${status.tone}`));
			append(pill, $('span.dot')).setAttribute('aria-hidden', 'true');
			append(pill, $('span')).textContent = status.label;
		} else {
			renderChannelPills(pills, channelPills(entry));
		}
		const description = append(words, $('.volt-channel-card-description'));
		description.textContent = entry.unavailable ?? entry.description;
		card.title = entry.unavailable ?? entry.description;
		this._register(addDisposableListener(card, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(card, 'click', () => this.pick(entry)));
		this._register(addDisposableListener(card, 'mousemove', () => {
			if (this.active !== entry.kind) {
				this.setActive(this.cards.find(item => item.entry === entry), false);
			}
		}));
		return card;
	}

	private setActive(card: ICard | undefined, focus: boolean): void {
		this.active = card?.entry.kind;
		for (const item of this.cards) {
			const selected = item === card;
			item.element.classList.toggle('active', selected);
			item.element.setAttribute('aria-selected', String(selected));
		}
		if (card) {
			card.element.id = `volt-channel-card-${card.entry.kind}`;
			this.search.setAttribute('aria-activedescendant', card.element.id);
			if (focus) {
				card.element.focus();
			}
		} else {
			this.search.removeAttribute('aria-activedescendant');
		}
	}

	private pick(entry: IVoltChannelCatalogEntry): void {
		if (!this.choose(entry)) {
			return;
		}
		this.active = entry.kind;
		this.dialog.classList.add('hidden');
		this.form.value = this.instantiationService.createInstance(ChannelConnectDialog, this.overlay, entry, this.state, {
			overlay: this.overlay,
			back: () => this.back(),
			close: () => this.dispose(),
		});
	}

	private back(): void {
		this.form.clear();
		this.dialog.classList.remove('hidden');
		void this.refresh();
		const card = this.cards.find(item => item.entry.kind === this.active);
		if (card) {
			card.element.scrollIntoView({ block: 'nearest' });
		}
		this.search.focus();
	}

	/** The card next to the active one: across the row, or the nearest one in the row above or below. */
	private neighbour(key: string): ICard | undefined {
		const at = this.cards.findIndex(card => card.entry.kind === this.active);
		if (at < 0) {
			return this.cards[0];
		}
		if (key === 'ArrowLeft' || key === 'ArrowRight') {
			return this.cards[at + (key === 'ArrowLeft' ? -1 : 1)];
		}
		const from = this.cards[at].element.getBoundingClientRect();
		let best: ICard | undefined;
		let bestScore = Infinity;
		for (const card of this.cards) {
			const box = card.element.getBoundingClientRect();
			const dy = key === 'ArrowDown' ? box.top - from.top : from.top - box.top;
			if (dy <= 1) {
				continue;
			}
			const score = dy * 4 + Math.abs(box.left - from.left);
			if (score < bestScore) {
				bestScore = score;
				best = card;
			}
		}
		return best;
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (this.form.value) {
			return;
		}
		switch (e.key) {
			case 'Escape':
				e.preventDefault();
				e.stopPropagation();
				if (this.search.value) {
					this.search.value = '';
					this.renderCards();
				} else {
					this.dispose();
				}
				return;
			case 'Enter': {
				const card = this.cards.find(item => item.entry.kind === this.active);
				if (card && !e.isComposing) {
					e.preventDefault();
					e.stopPropagation();
					this.pick(card.entry);
				}
				return;
			}
			case 'ArrowDown':
			case 'ArrowUp':
			case 'ArrowLeft':
			case 'ArrowRight': {
				// In the search field left and right move the caret.
				if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && getActiveElement() === this.search) {
					return;
				}
				const next = this.neighbour(e.key);
				e.preventDefault();
				if (next) {
					this.setActive(next, getActiveElement() !== this.search);
					next.element.scrollIntoView({ block: 'nearest' });
				}
				return;
			}
			case 'Tab': {
				// Focus moves between the search and the active card only.
				const card = this.cards.find(item => item.entry.kind === this.active);
				e.preventDefault();
				(getActiveElement() === this.search && card ? card.element : this.search).focus();
				return;
			}
		}
	}
}
