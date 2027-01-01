/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The banner: when a chat that is not on the phone's screen asks something or finishes, a card
// slides down from the top with its avatar, its title and one line. A tap opens the chat; a pull
// down opens a reply field under the line; a push up, or six seconds, puts it away. One banner at a
// time: the queue (voltMobilePresenceModel.ts) holds the rest.

import './media/voltMobilePresence.css';
import { $, addDisposableListener, append, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { createMobileAvatar, IVoltMobileAvatarElement } from './voltMobileAvatar.js';
import { bannerGesture, IVoltMobileBanner, VoltMobileBannerKind } from './voltMobilePresenceModel.js';

/** A banner nobody touched leaves after this long. */
export const VOLT_MOBILE_BANNER_MS = 6000;
/** A pull past the banner's place moves it this much per px of finger travel. */
const PULL_RESISTANCE = 0.35;

export interface IVoltMobileBannerHandlers {
	/** The banner was tapped: show its chat. */
	open(chatId: string): void;
	/** Sends `text` to the chat the way its composer would. Resolves false when it could not be sent. */
	reply(chatId: string, text: string): Promise<boolean>;
	/** `chatId`'s banner left the screen (pushed away, timed out, answered): the next in line may show. */
	dismissed(chatId: string): void;
}

function kindLabel(kind: VoltMobileBannerKind): string {
	switch (kind) {
		case 'needs': return localize('voltMobile.banner.kind.needs', "Needs you");
		case 'done': return localize('voltMobile.banner.kind.done', "Finished");
		case 'failed': return localize('voltMobile.banner.kind.failed', "Failed");
	}
}

interface IBannerDrag {
	readonly pointerId: number;
	readonly startY: number;
	lastY: number;
	lastTime: number;
	velocity: number;
}

export class VoltMobileBannerView extends Disposable {

	private readonly element: HTMLElement;
	private readonly main: HTMLElement;
	private readonly avatar: IVoltMobileAvatarElement;
	private readonly title: HTMLElement;
	private readonly kind: HTMLElement;
	private readonly line: HTMLElement;
	private readonly input: HTMLInputElement;
	private readonly send: HTMLButtonElement;
	private readonly error: HTMLElement;
	private banner: IVoltMobileBanner | undefined;
	private expanded = false;
	private sending = false;
	private drag: IBannerDrag | undefined;
	private readonly timer = this._register(new RunOnceScheduler(() => this.dismiss(), VOLT_MOBILE_BANNER_MS));

	constructor(
		root: HTMLElement,
		private readonly handlers: IVoltMobileBannerHandlers,
	) {
		super();
		this.element = append(root, $('.volt-mobile-banner'));
		this.element.setAttribute('role', 'status');
		this.element.setAttribute('aria-live', 'polite');
		this.main = append(this.element, $('.main'));
		this.main.setAttribute('role', 'button');
		this.main.tabIndex = -1;
		this.avatar = createMobileAvatar(this.main, 'small');
		const texts = append(this.main, $('.texts'));
		const head = append(texts, $('.head'));
		this.title = append(head, $('span.title'));
		this.kind = append(head, $('span.kind'));
		this.line = append(texts, $('.line'));

		// The reply field is there only once the banner is pulled down, and takes the keyboard only
		// when the person taps it: nothing here focuses it.
		const reply = append(this.element, $('.reply'));
		this.input = append(reply, $('input')) as HTMLInputElement;
		this.input.type = 'text';
		this.input.autocomplete = 'off';
		this.input.enterKeyHint = 'send';
		this.input.placeholder = localize('voltMobile.banner.reply', "Reply");
		this.input.setAttribute('aria-label', localize('voltMobile.banner.replyAria', "Reply to this chat"));
		this.send = append(reply, $('button.send')) as HTMLButtonElement;
		this.send.type = 'button';
		this.send.disabled = true;
		this.send.setAttribute('aria-label', localize('voltMobile.banner.send', "Send"));
		this.send.appendChild(renderIcon(Codicon.arrowUp));
		this.error = append(this.element, $('.error'));
		this.error.hidden = true;
		this.error.setAttribute('role', 'alert');
		append(this.element, $('.grip')).setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => this.element.remove()));

		this._register(addDisposableListener(this.input, 'input', () => {
			this.send.disabled = this.sending || !this.input.value.trim();
			this.error.hidden = true;
		}));
		this._register(addDisposableListener(this.input, 'keydown', e => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				void this.submit();
			} else if (e.key === 'Escape') {
				this.dismiss();
			}
		}));
		this._register(addDisposableListener(this.send, 'click', () => void this.submit()));

		// The banner follows the finger: down to open the reply, up to be rid of it, a tap to open the chat.
		this._register(addDisposableListener(this.element, 'pointerdown', e => this.onDown(e)));
		this._register(addDisposableListener(this.element, 'pointermove', e => this.onMove(e)));
		this._register(addDisposableListener(this.element, 'pointerup', e => this.onUp(e, false)));
		this._register(addDisposableListener(this.element, 'pointercancel', e => this.onUp(e, true)));
		this._register(addDisposableListener(this.main, 'keydown', e => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.openChat();
			}
		}));
	}

	/** The chat whose banner is on screen. */
	get chatId(): string | undefined {
		return this.banner?.chatId;
	}

	/** Slides `banner` in. The same chat's newer banner only changes the words: a reply being typed stays. */
	show(banner: IVoltMobileBanner): void {
		const same = this.banner?.chatId === banner.chatId;
		if (!same && this.holds) {
			// A reply is being typed or sent on the one up now: the other waits its turn.
			return;
		}
		this.banner = banner;
		this.element.classList.remove('kind-needs', 'kind-done', 'kind-failed');
		this.element.classList.add(`kind-${banner.kind}`);
		this.avatar.set(banner.avatar, banner.kind === 'needs' ? 'input' : banner.kind === 'failed' ? 'failed' : 'done');
		this.title.textContent = banner.title;
		this.kind.textContent = kindLabel(banner.kind);
		this.line.textContent = banner.line;
		this.main.setAttribute('aria-label', localize('voltMobile.banner.aria', "{0}, {1}: {2}. Open the chat", banner.title, kindLabel(banner.kind), banner.line));
		if (!same) {
			this.setExpanded(false);
			this.input.value = '';
			this.send.disabled = true;
			this.error.hidden = true;
		}
		this.element.classList.add('shown');
		this.main.tabIndex = 0;
		if (!this.expanded) {
			this.timer.schedule();
		}
	}

	/** A reply typed into the banner, or on its way: the banner is not taken from under it. */
	private get holds(): boolean {
		return !!this.banner && (this.sending || (this.expanded && !!this.input.value.trim()));
	}

	/** Takes the banner off the screen, unless a reply is being typed or sent in it. */
	hide(): void {
		if (!this.holds) {
			this.close();
		}
	}

	/** Off the screen, and the next in line may show. */
	private leave(): void {
		const chatId = this.banner?.chatId;
		this.close();
		if (chatId) {
			this.handlers.dismissed(chatId);
		}
	}

	private close(): void {
		this.timer.cancel();
		this.drag = undefined;
		this.banner = undefined;
		this.element.classList.remove('shown', 'dragging');
		this.element.style.translate = '';
		this.main.tabIndex = -1;
		if (this.element.contains(this.element.ownerDocument.activeElement)) {
			this.input.blur();
		}
		this.setExpanded(false);
	}

	private dismiss(): void {
		// What the person is typing is never thrown away by the clock.
		if (this.holds) {
			return;
		}
		this.leave();
	}

	private setExpanded(expanded: boolean): void {
		if (expanded === this.expanded) {
			return;
		}
		this.expanded = expanded;
		this.element.classList.toggle('expanded', expanded);
		if (expanded) {
			// Opened to be answered: it stays until it is.
			this.timer.cancel();
		}
	}

	private openChat(): void {
		const chatId = this.banner?.chatId;
		if (!chatId) {
			return;
		}
		voltHaptic('tick');
		this.close();
		this.handlers.open(chatId);
		this.handlers.dismissed(chatId);
	}

	private async submit(): Promise<void> {
		const chatId = this.banner?.chatId;
		const text = this.input.value.trim();
		if (!chatId || !text || this.sending) {
			return;
		}
		voltHaptic('tick');
		this.sending = true;
		this.send.disabled = true;
		this.input.readOnly = true;
		this.error.hidden = true;
		let sent = false;
		try {
			sent = await this.handlers.reply(chatId, text);
		} catch {
			sent = false;
		}
		this.sending = false;
		this.input.readOnly = false;
		if (this._store.isDisposed) {
			return;
		}
		if (sent) {
			this.input.value = '';
			this.leave();
			return;
		}
		// The words stay in the field: nothing typed is lost to a send that did not go through.
		if (this.banner?.chatId === chatId) {
			this.send.disabled = false;
			this.error.textContent = localize('voltMobile.banner.sendFailed', "Not sent. Your reply is still here: try again, or open the chat.");
			this.error.hidden = false;
		}
	}

	private onDown(e: PointerEvent): void {
		if (!this.banner || this.drag || (e.pointerType === 'mouse' && e.button !== 0)) {
			return;
		}
		// The field and its button are for typing and sending, not for moving the banner.
		if (isHTMLElement(e.target) && e.target.closest('.reply')) {
			return;
		}
		this.drag = { pointerId: e.pointerId, startY: e.clientY, lastY: e.clientY, lastTime: e.timeStamp, velocity: 0 };
		this.timer.cancel();
		try {
			this.element.setPointerCapture(e.pointerId);
		} catch {
			// The pointer is gone already; the move and up handlers cope without the capture.
		}
	}

	private onMove(e: PointerEvent): void {
		const drag = this.drag;
		if (!drag || e.pointerId !== drag.pointerId) {
			return;
		}
		const elapsed = e.timeStamp - drag.lastTime;
		if (elapsed > 0) {
			drag.velocity = (e.clientY - drag.lastY) / elapsed;
		}
		drag.lastY = e.clientY;
		drag.lastTime = e.timeStamp;
		const dy = e.clientY - drag.startY;
		this.element.classList.add('dragging');
		// Up it goes with the finger; down it only leans, since it has nowhere further to go.
		this.element.style.translate = `0 ${Math.round(dy < 0 ? dy : dy * PULL_RESISTANCE)}px`;
	}

	private onUp(e: PointerEvent, cancelled: boolean): void {
		const drag = this.drag;
		if (!drag || e.pointerId !== drag.pointerId) {
			return;
		}
		this.drag = undefined;
		this.element.classList.remove('dragging');
		this.element.style.translate = '';
		const gesture = cancelled ? 'none' : bannerGesture(e.clientY - drag.startY, drag.velocity);
		switch (gesture) {
			case 'dismiss':
				// Pushed away by hand, with whatever was typed in it: that is the person's call.
				if (!this.sending) {
					this.leave();
				}
				return;
			case 'expand':
				voltHaptic('tick');
				this.setExpanded(true);
				return;
			case 'tap':
				this.openChat();
				return;
			case 'none':
				if (!this.expanded) {
					this.timer.schedule();
				}
				return;
		}
	}
}
