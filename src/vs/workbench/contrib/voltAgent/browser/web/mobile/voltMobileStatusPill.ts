/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The status pill: while a chat works on the computer and the phone shows something else, a small
// pill floats over the bottom bar ("Claude is working", then the project). A tap opens that chat; with
// several at work it says how many and opens their list as a sheet.

import './media/voltMobilePresence.css';
import { $, addDisposableListener, append } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../../base/browser/ui/list/list.js';
import { VoltSheet } from '../../../../../../base/browser/ui/voltMobile/voltSheet.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../../platform/list/browser/listService.js';
import { createMobileAvatar, IVoltMobileAvatarElement } from './voltMobileAvatar.js';
import { activeChatLine, IVoltMobileActiveChat, VoltMobileStatusPill } from './voltMobilePresenceModel.js';

const ROW_HEIGHT = 60;
/** Rows the sheet shows before its list scrolls. */
const MAX_ROWS = 6;

interface IActiveRowTemplate {
	readonly avatar: IVoltMobileAvatarElement;
	readonly title: HTMLElement;
	readonly line: HTMLElement;
}

class ActiveChatDelegate implements IListVirtualDelegate<IVoltMobileActiveChat> {
	getHeight(): number {
		return ROW_HEIGHT;
	}
	getTemplateId(): string {
		return 'activeChat';
	}
}

class ActiveChatRenderer implements IListRenderer<IVoltMobileActiveChat, IActiveRowTemplate> {
	readonly templateId = 'activeChat';

	renderTemplate(container: HTMLElement): IActiveRowTemplate {
		const row = append(container, $('.volt-mobile-active-row'));
		const avatar = createMobileAvatar(row, 'small');
		const texts = append(row, $('.texts'));
		return { avatar, title: append(texts, $('.title')), line: append(texts, $('.line')) };
	}

	renderElement(chat: IVoltMobileActiveChat, _index: number, template: IActiveRowTemplate): void {
		template.avatar.set(chat.avatar, chat.tone);
		template.title.textContent = chat.title;
		// allow-any-unicode-next-line
		template.line.textContent = chat.agent ? `${chat.agent} · ${activeChatLine(chat)}` : activeChatLine(chat);
	}

	disposeTemplate(): void { }
}

export class VoltMobileStatusPillView extends Disposable {

	private readonly element: HTMLButtonElement;
	private readonly text: HTMLElement;
	private readonly more: HTMLElement;
	private pill: VoltMobileStatusPill = { kind: 'hidden' };
	private shown = false;
	/** The sheet of chats at work, while it is open. */
	private sheet: { readonly sheet: VoltSheet; readonly list: WorkbenchList<IVoltMobileActiveChat>; readonly host: HTMLElement } | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly open: (chatId: string) => void,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.element = append(root, $('button.volt-mobile-status-pill')) as HTMLButtonElement;
		this.element.type = 'button';
		this.element.disabled = true;
		append(this.element, $('span.spinner')).appendChild(renderIcon(ThemeIcon.modify(Codicon.loading, 'spin')));
		this.text = append(this.element, $('span.text'));
		this.more = append(this.element, $('span.more'));
		this.more.appendChild(renderIcon(Codicon.chevronUp));
		this._register(toDisposable(() => {
			this.sheet?.sheet.hide();
			this.element.remove();
		}));
		this._register(addDisposableListener(this.element, 'click', () => this.tap()));
	}

	/** Draws `pill`; `visible` is whether the screen has room for it (a phone, no keyboard, no chat on screen). */
	update(pill: VoltMobileStatusPill, visible: boolean): void {
		this.pill = pill;
		const shown = visible && pill.kind !== 'hidden';
		if (pill.kind !== 'hidden') {
			// Its last words stay while it leaves, rather than an empty pill sliding away.
			this.text.textContent = pill.text;
			this.more.hidden = pill.kind !== 'many';
			this.element.setAttribute('aria-label', pill.kind === 'many'
				? localize('voltMobile.pill.manyAria', "{0}. Show them", pill.text)
				: localize('voltMobile.pill.oneAria', "{0}. Open the chat", pill.text));
		}
		if (shown !== this.shown) {
			this.shown = shown;
			this.element.classList.toggle('shown', shown);
			this.element.disabled = !shown;
		}
		this.syncSheet();
	}

	private tap(): void {
		voltHaptic('tick');
		if (this.pill.kind === 'one') {
			this.open(this.pill.chat.id);
		} else if (this.pill.kind === 'many') {
			this.showSheet(this.pill.chats);
		}
	}

	private showSheet(chats: readonly IVoltMobileActiveChat[]): void {
		if (this.sheet) {
			return;
		}
		const store = new DisposableStore();
		const sheet = store.add(new VoltSheet({
			container: this.root,
			ariaLabel: localize('voltMobile.pill.sheet', "Agents working"),
			title: localize('voltMobile.pill.sheet', "Agents working"),
			// Its rows scroll themselves: the sheet moves only from the list's top.
			canDragFrom: () => !this.sheet || this.sheet.list.scrollTop <= 0,
		}));
		const host = append(sheet.body, $('.volt-mobile-active-list'));
		const list = store.add(this.instantiationService.createInstance(WorkbenchList<IVoltMobileActiveChat>, 'VoltMobileActiveChats', host, new ActiveChatDelegate(), [new ActiveChatRenderer()], {
			identityProvider: { getId: (chat: IVoltMobileActiveChat) => chat.id },
			multipleSelectionSupport: false,
			horizontalScrolling: false,
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('voltMobile.pill.sheet', "Agents working"),
				getAriaLabel: (chat: IVoltMobileActiveChat) => `${chat.title}, ${activeChatLine(chat)}`,
			},
		}));
		store.add(list.onDidOpen(e => {
			if (e.element) {
				const id = e.element.id;
				sheet.hide();
				this.open(id);
			}
		}));
		this.sheet = { sheet, list, host };
		Event.once(sheet.onDidHide)(() => {
			this.sheet = undefined;
			store.dispose();
		});
		this.setRows(chats);
		sheet.show();
	}

	/** The open sheet follows the chats at work; with none left it closes. */
	private syncSheet(): void {
		if (!this.sheet) {
			return;
		}
		if (this.pill.kind === 'hidden') {
			this.sheet.sheet.hide();
		} else {
			this.setRows(this.pill.kind === 'many' ? this.pill.chats : [this.pill.chat]);
		}
	}

	private setRows(chats: readonly IVoltMobileActiveChat[]): void {
		if (!this.sheet) {
			return;
		}
		const { list, host, sheet } = this.sheet;
		const height = Math.min(chats.length, MAX_ROWS) * ROW_HEIGHT;
		host.style.height = `${height}px`;
		list.layout(height, this.root.clientWidth);
		list.splice(0, list.length, [...chats]);
		if (sheet.visible) {
			sheet.layout();
		}
	}
}
