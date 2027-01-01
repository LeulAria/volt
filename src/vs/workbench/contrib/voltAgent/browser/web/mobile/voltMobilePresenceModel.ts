/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a phone shows of the chats that are not on its screen, worked out from the same chats, Inbox
// and live work the lists use (voltMobileHomeModel.ts). No DOM here: the bottom bar's items, the
// status pill over it, the banners that slide down from the top, and the rail of other chats in an
// open chat.

import { localize } from '../../../../../../nls.js';
import { AgentSessionAttention, AgentSessionStatus, IAgentSessionMeta } from '../../../../../services/voltRuntime/common/history/agentHistory.js';
import { sessionHomeShelf, sessionStamp } from '../../../common/agentSessionStatus.js';
import { isFailedChat, isWorkingChat, IVoltMobileAvatar, IVoltMobileHomeContext, mobileAvatar } from './voltMobileHomeModel.js';

//#region Who works

/** Who is at work, from the model a chat runs on ("Claude", "Codex"); the model's own name when it is none of them. */
export function agentNameOf(model: string | undefined): string | undefined {
	const text = (model ?? '').trim();
	if (!text) {
		return undefined;
	}
	const lower = text.toLowerCase();
	if (/claude|opus|sonnet|haiku|fable|mythos/.test(lower)) {
		return 'Claude';
	}
	if (/codex|gpt|openai|\bo[134]\b/.test(lower)) {
		return 'Codex';
	}
	if (lower.includes('gemini')) {
		return 'Gemini';
	}
	if (lower.includes('cursor')) {
		return 'Cursor';
	}
	if (lower.includes('grok')) {
		return 'Grok';
	}
	return text;
}

//#endregion

//#region Chats at work or waiting

/** A chat that is doing something, or wants something, while the phone shows something else. */
export interface IVoltMobileActiveChat {
	readonly id: string;
	readonly title: string;
	readonly project?: string;
	/** Who works in it ("Claude"). */
	readonly agent?: string;
	/** `input`: it waits on the user. `working`: its agent runs. */
	readonly tone: 'input' | 'working';
	/** When it last changed. */
	readonly stamp: number;
	readonly avatar: IVoltMobileAvatar;
}

export interface IVoltMobileChatFacts {
	readonly title: string;
	readonly project?: string;
	readonly model?: string;
}

/**
 * The chats that are active: those that wait on the user first (the longest wait on top), then
 * those at work (the latest change first). Archived and snoozed chats are left alone, as are chats
 * whose run failed: nothing is going on in them.
 */
export function activeChats(sessions: readonly IAgentSessionMeta[], context: IVoltMobileHomeContext, factsOf: (session: IAgentSessionMeta) => IVoltMobileChatFacts): IVoltMobileActiveChat[] {
	const out: IVoltMobileActiveChat[] = [];
	for (const session of sessions) {
		if (session.archived || sessionHomeShelf(session) === 'snooze') {
			continue;
		}
		const needs = context.inbox.get(session.id)?.group === 'needsYou' && !isFailedChat(session);
		const working = isWorkingChat(session, context);
		if (!needs && !working) {
			continue;
		}
		const facts = factsOf(session);
		out.push({
			id: session.id,
			title: facts.title,
			project: facts.project || undefined,
			agent: agentNameOf(facts.model),
			tone: needs ? 'input' : 'working',
			stamp: context.inbox.get(session.id)?.stamp ?? sessionStamp(session),
			avatar: mobileAvatar(facts.project || facts.title),
		});
	}
	return out.sort((a, b) => {
		if (a.tone !== b.tone) {
			return a.tone === 'input' ? -1 : 1;
		}
		return (a.tone === 'input' ? a.stamp - b.stamp : b.stamp - a.stamp) || a.id.localeCompare(b.id);
	});
}

export function activeChatStatus(chat: Pick<IVoltMobileActiveChat, 'tone'>): string {
	return chat.tone === 'input' ? localize('voltMobile.presence.needsYou', "Needs you") : localize('voltMobile.presence.working', "Working");
}

/** The project, then "Working" or "Needs you": what stands beside a chat's name in the rail and in the pill's sheet. */
export function activeChatLine(chat: Pick<IVoltMobileActiveChat, 'tone' | 'project'>): string {
	// allow-any-unicode-next-line
	return chat.project ? `${chat.project} · ${activeChatStatus(chat)}` : activeChatStatus(chat);
}

//#endregion

//#region The status pill

/** What the pill takes of a page's foot, its gap to the bottom bar included: lists end this much later. */
export const VOLT_MOBILE_STATUS_PILL_ROOM = 52;

export type VoltMobileStatusPill =
	| { readonly kind: 'hidden' }
	| { readonly kind: 'one'; readonly chat: IVoltMobileActiveChat; readonly text: string }
	| { readonly kind: 'many'; readonly chats: readonly IVoltMobileActiveChat[]; readonly text: string };

/**
 * The pill over the bottom bar: the one chat at work by who works and where, several as a count
 * that opens their list. The chat on screen is not in it: its own transcript says it works.
 */
export function statusPill(active: readonly IVoltMobileActiveChat[], onScreen: string | undefined): VoltMobileStatusPill {
	const working = active.filter(chat => chat.tone === 'working' && chat.id !== onScreen);
	if (!working.length) {
		return { kind: 'hidden' };
	}
	if (working.length > 1) {
		return { kind: 'many', chats: working, text: localize('voltMobile.pill.many', "{0} agents working", working.length) };
	}
	const chat = working[0];
	const who = chat.agent
		? localize('voltMobile.pill.agent', "{0} is working", chat.agent)
		: localize('voltMobile.pill.anAgent', "An agent is working");
	// allow-any-unicode-next-line
	return { kind: 'one', chat, text: chat.project ? `${who} · ${chat.project}` : who };
}

//#endregion

//#region Banners

/** `needs`: an approval or a question. `done`: a reply finished. `failed`: a run broke. */
export type VoltMobileBannerKind = 'needs' | 'done' | 'failed';

export interface IVoltMobileBanner {
	readonly chatId: string;
	readonly kind: VoltMobileBannerKind;
	readonly title: string;
	/** One line: the question's first line, the reply's, or why the run failed. */
	readonly line: string;
	readonly avatar: IVoltMobileAvatar;
}

/** What of a chat a banner is decided from, kept from one look to the next. */
export interface IVoltMobileBannerSnapshot {
	readonly status: AgentSessionStatus;
	readonly attention?: AgentSessionAttention;
	/** At work, as history or the orchestrator knows it. */
	readonly busy: boolean;
}

export function bannerSnapshot(session: IAgentSessionMeta, context: Pick<IVoltMobileHomeContext, 'live'>): IVoltMobileBannerSnapshot {
	return { status: session.status, attention: session.attention, busy: isWorkingChat(session, context) };
}

/**
 * Whether a chat's change is worth a banner. A chat seen for the first time gets none (the page
 * has just loaded, or the chat was just made): only what happens while the phone looks on.
 */
export function bannerKindFor(before: IVoltMobileBannerSnapshot | undefined, after: IVoltMobileBannerSnapshot): VoltMobileBannerKind | undefined {
	if (!before) {
		return undefined;
	}
	if (after.attention && after.attention !== before.attention) {
		return 'needs';
	}
	if (before.busy && !after.busy && !after.attention) {
		if (after.status === 'done') {
			return 'done';
		}
		if (after.status === 'error') {
			return 'failed';
		}
	}
	return undefined;
}

/** The banner's line when the chat has nothing of its own to say. */
export function bannerFallbackLine(kind: VoltMobileBannerKind, attention: AgentSessionAttention | undefined): string {
	switch (kind) {
		case 'needs': return attention === 'approval' ? localize('voltMobile.banner.approval', "Waiting for your approval") : localize('voltMobile.banner.question', "Has a question for you");
		case 'done': return localize('voltMobile.banner.done', "Finished");
		case 'failed': return localize('voltMobile.banner.failed', "The run failed");
	}
}

/** Banners that wait behind the one on screen; past this the oldest "finished" one gives way. */
export const VOLT_MOBILE_BANNER_WAITING = 4;

/**
 * One banner at a time, the rest in line. A chat has one banner at most: its newer one takes the
 * older one's place, on screen or in line. What needs the user goes ahead of what merely finished,
 * but never cuts off the banner being read.
 */
export class VoltMobileBannerQueue {

	private shown: IVoltMobileBanner | undefined;
	private waiting: IVoltMobileBanner[] = [];

	get current(): IVoltMobileBanner | undefined {
		return this.shown;
	}

	get size(): number {
		return this.waiting.length + (this.shown ? 1 : 0);
	}

	/** Adds a banner. True when the banner on screen is a different one now (draw it). */
	push(banner: IVoltMobileBanner): boolean {
		if (this.shown?.chatId === banner.chatId) {
			const same = this.shown.kind === banner.kind && this.shown.line === banner.line && this.shown.title === banner.title;
			this.shown = banner;
			return !same;
		}
		this.waiting = this.waiting.filter(entry => entry.chatId !== banner.chatId);
		if (!this.shown) {
			this.shown = banner;
			return true;
		}
		if (banner.kind === 'done') {
			this.waiting.push(banner);
		} else {
			// After the others that need the user, before the ones that finished.
			const at = this.waiting.findIndex(entry => entry.kind === 'done');
			this.waiting.splice(at === -1 ? this.waiting.length : at, 0, banner);
		}
		while (this.waiting.length > VOLT_MOBILE_BANNER_WAITING) {
			const finished = this.waiting.findIndex(entry => entry.kind === 'done');
			this.waiting.splice(finished === -1 ? 0 : finished, 1);
		}
		return false;
	}

	/** The banner on screen is done with: the next in line takes its place. */
	next(): IVoltMobileBanner | undefined {
		this.shown = this.waiting.shift();
		return this.shown;
	}

	/** The chat came on screen, or is gone: its banners are moot. True when the one on screen was its. */
	forget(chatId: string): boolean {
		this.waiting = this.waiting.filter(entry => entry.chatId !== chatId);
		if (this.shown?.chatId === chatId) {
			this.shown = undefined;
			return true;
		}
		return false;
	}

	clear(): void {
		this.shown = undefined;
		this.waiting = [];
	}
}

/** The banner's swipe, from how far the finger went and how fast it left (px, px/ms; down is positive). */
export function bannerGesture(dy: number, velocity: number): 'expand' | 'dismiss' | 'tap' | 'none' {
	if (dy <= -24 || velocity <= -0.4) {
		return 'dismiss';
	}
	if (dy >= 28 || velocity >= 0.5) {
		return 'expand';
	}
	return Math.abs(dy) < 6 ? 'tap' : 'none';
}

//#endregion

//#region The rail of other chats

/** Avatars the rail shows; the rest are a count under them. */
export const VOLT_MOBILE_RAIL_LIMIT = 5;

export interface IVoltMobileRail {
	readonly chats: readonly IVoltMobileActiveChat[];
	/** Active chats the rail has no room for. */
	readonly more: number;
}

/**
 * The other active chats, beside the one on screen. With that one they are the chats in play: the
 * rail is empty (and hidden) when there are fewer than two of them.
 */
export function railChats(active: readonly IVoltMobileActiveChat[], onScreen: string | undefined, limit = VOLT_MOBILE_RAIL_LIMIT): IVoltMobileRail {
	if (!onScreen) {
		return { chats: [], more: 0 };
	}
	const others = active.filter(chat => chat.id !== onScreen);
	return { chats: others.slice(0, limit), more: Math.max(0, others.length - limit) };
}

/** A tap on a rail avatar: the first shows who it is, the second on the same one goes there. */
export function railTap(peeked: string | undefined, id: string): { readonly peek: string } | { readonly open: string } {
	return peeked === id ? { open: id } : { peek: id };
}

/** The avatar whose name shows stays shown only while its chat is still in the rail. */
export function railPeekAfter(peeked: string | undefined, rail: IVoltMobileRail): string | undefined {
	return peeked && rail.chats.some(chat => chat.id === peeked) ? peeked : undefined;
}

//#endregion
