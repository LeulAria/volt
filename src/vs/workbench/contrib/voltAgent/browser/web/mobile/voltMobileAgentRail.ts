/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The rail: in an open chat on a phone, the other active chats as a slim column of round avatars
// on the right edge. A tap on one shows its name and what it is doing beside it; a second tap on
// the same one switches to it. The rail steps off the screen while the chat is read or typed in.

import './media/voltMobilePresence.css';
import { $, addDisposableListener, append, isHTMLElement } from '../../../../../../base/browser/dom.js';
import { voltHaptic } from '../../../../../../base/browser/ui/voltMobile/voltTouchFeedback.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../../../base/common/types.js';
import { localize } from '../../../../../../nls.js';
import { createMobileAvatar } from './voltMobileAvatar.js';
import { activeChatLine, IVoltMobileRail, railPeekAfter, railTap } from './voltMobilePresenceModel.js';

/** A name left showing goes away by itself. */
const PEEK_MS = 3500;
/** The rail comes back this long after the transcript stopped moving. */
const BACK_AFTER_SCROLL_MS = 900;
/** How far a finger travels before it counts as scrolling the transcript. */
const SCROLL_SLOP = 8;

export class VoltMobileAgentRail extends Disposable {

	private readonly element: HTMLElement;
	private readonly items: HTMLElement;
	private readonly more: HTMLElement;
	private readonly peek: HTMLElement;
	private readonly peekName: HTMLElement;
	private readonly peekStatus: HTMLElement;
	private readonly rendered = this._register(new DisposableStore());
	private readonly buttons = new Map<string, HTMLButtonElement>();
	private rail: IVoltMobileRail = { chats: [], more: 0 };
	private signature = '';
	private peeked: string | undefined;
	private shown = false;
	private typing = false;
	private scrolling = false;
	private readonly peekTimer = this._register(new RunOnceScheduler(() => this.setPeek(undefined), PEEK_MS));
	private readonly backTimer = this._register(new RunOnceScheduler(() => {
		this.scrolling = false;
		this.syncAway();
	}, BACK_AFTER_SCROLL_MS));

	constructor(
		root: HTMLElement,
		private readonly open: (chatId: string) => void,
	) {
		super();
		this.element = append(root, $('aside.volt-mobile-rail'));
		this.element.setAttribute('aria-label', localize('voltMobile.rail', "Other Active Chats"));
		this.items = append(this.element, $('.items'));
		this.items.style.display = 'contents';
		this.more = append(this.element, $('span.more'));
		this.more.hidden = true;
		this.peek = append(this.element, $('.volt-mobile-rail-peek'));
		this.peek.hidden = true;
		this.peek.setAttribute('role', 'status');
		this.peekName = append(this.peek, $('span.name'));
		this.peekStatus = append(this.peek, $('span.status'));
		this._register(toDisposable(() => this.element.remove()));

		// The transcript moving under a finger (it scrolls itself, so there is no scroll event to hear),
		// a wheel, or any box scrolling natively: the rail gets out of the way of what is being read.
		let touchStartY: number | undefined;
		this._register(addDisposableListener(root, 'touchstart', e => touchStartY = e.touches[0]?.clientY, { passive: true, capture: true }));
		const moved = (e: Event) => {
			if (!this.shown || (isHTMLElement(e.target) && this.element.contains(e.target))) {
				return;
			}
			// A finger that only wobbled on its way to a tap moved nothing.
			if (e.type === 'touchmove' && touchStartY !== undefined && Math.abs(((e as TouchEvent).touches[0]?.clientY ?? touchStartY) - touchStartY) < SCROLL_SLOP) {
				return;
			}
			if (!this.scrolling) {
				this.scrolling = true;
				this.syncAway();
			}
			this.backTimer.schedule();
		};
		this._register(addDisposableListener(root, 'touchmove', moved, { passive: true, capture: true }));
		this._register(addDisposableListener(root, 'wheel', moved, { passive: true, capture: true }));
		this._register(addDisposableListener(root, 'scroll', moved, { passive: true, capture: true }));
		// A tap anywhere else puts a shown name away.
		this._register(addDisposableListener(root, 'pointerdown', e => {
			if (this.peeked && isHTMLElement(e.target) && !this.element.contains(e.target)) {
				this.setPeek(undefined);
			}
		}, true));
	}

	/** Draws `rail`; `visible` is whether a chat is on a phone's screen; `typing` is the keyboard being up. */
	update(rail: IVoltMobileRail, visible: boolean, typing: boolean): void {
		this.rail = rail;
		this.typing = typing;
		const signature = rail.chats.map(chat => `${chat.id}|${chat.tone}|${chat.avatar.initial}|${chat.avatar.hue}|${chat.title}|${chat.project ?? ''}`).join('\n') + `\n+${rail.more}`;
		const redrawn = signature !== this.signature;
		if (redrawn) {
			this.signature = signature;
			this.render();
		}
		const shown = visible && rail.chats.length > 0;
		if (shown !== this.shown) {
			this.shown = shown;
			this.element.classList.toggle('shown', shown);
			if (!shown) {
				this.scrolling = false;
				this.backTimer.cancel();
			}
		}
		// A name stays up only while its chat is still in the rail.
		const keep = shown ? railPeekAfter(this.peeked, rail) : undefined;
		if (keep !== this.peeked || (redrawn && keep)) {
			// New buttons: the ring and the name go back on the one they were on.
			this.peeked = undefined;
			this.setPeek(keep);
		}
		this.syncAway();
	}

	private render(): void {
		this.rendered.clear();
		this.buttons.clear();
		this.items.replaceChildren();
		for (const chat of this.rail.chats) {
			const button = append(this.items, $('button.volt-mobile-rail-item')) as HTMLButtonElement;
			button.type = 'button';
			button.setAttribute('aria-label', localize('voltMobile.rail.item', "{0}, {1}. Tap twice to open", chat.title, activeChatLine(chat)));
			createMobileAvatar(button, 'small').set(chat.avatar, chat.tone);
			this.rendered.add(addDisposableListener(button, 'click', () => this.tap(chat.id)));
			this.buttons.set(chat.id, button);
		}
		this.more.hidden = this.rail.more <= 0;
		this.more.textContent = `+${this.rail.more}`;
		this.more.setAttribute('aria-label', localize('voltMobile.rail.more', "{0} more active chats", this.rail.more));
	}

	private tap(id: string): void {
		voltHaptic('tick');
		const result = railTap(this.peeked, id);
		if (hasKey(result, { open: true })) {
			this.setPeek(undefined);
			this.open(result.open);
		} else {
			this.setPeek(result.peek);
		}
	}

	private setPeek(id: string | undefined): void {
		const chat = id ? this.rail.chats.find(candidate => candidate.id === id) : undefined;
		const button = chat ? this.buttons.get(chat.id) : undefined;
		if (this.peeked !== chat?.id) {
			this.buttons.get(this.peeked ?? '')?.classList.remove('peeked');
			this.peeked = chat?.id;
			button?.classList.add('peeked');
		}
		this.peek.hidden = !chat || !button;
		if (!chat || !button) {
			this.peekTimer.cancel();
			return;
		}
		this.peekName.textContent = chat.title;
		this.peekStatus.textContent = activeChatLine(chat);
		// Level with its avatar.
		this.peek.style.top = `${button.offsetTop - 2}px`;
		this.peekTimer.schedule();
	}

	private syncAway(): void {
		const away = this.typing || this.scrolling;
		this.element.classList.toggle('away', away);
		if (away && this.peeked) {
			this.setPeek(undefined);
		}
	}
}
