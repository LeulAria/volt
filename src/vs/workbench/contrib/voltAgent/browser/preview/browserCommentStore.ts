/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IAgentDisplayMention } from '../composer/agentMentions.js';

/** `(payload)`: scrolls the browser tab showing a picked element (a chip's browser_element block) to it. */
export const REVEAL_BROWSER_ELEMENT_COMMAND_ID = 'volt.browser.revealElement';

/**
 * Hovering `element` (a chip in the chat) a moment scrolls the browser to what it points at and
 * flashes it; passing over does nothing.
 */
export function revealBrowserElementOnHover(element: HTMLElement, payload: () => string | undefined, commandService: ICommandService): IDisposable {
	let timer: IDisposable | undefined;
	const cancel = () => {
		timer?.dispose();
		timer = undefined;
	};
	const enter = addDisposableListener(element, 'mouseenter', () => {
		cancel();
		timer = disposableTimeout(() => {
			const value = payload();
			if (value) {
				void commandService.executeCommand(REVEAL_BROWSER_ELEMENT_COMMAND_ID, value);
			}
		}, 250);
	});
	const leave = addDisposableListener(element, 'mouseleave', cancel);
	return toDisposable(() => {
		cancel();
		enter.dispose();
		leave.dispose();
	});
}

export interface IBrowserCommentBounds {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

/** One element or region a comment points at: its chip label, the block the agent reads, where it is. */
export interface IBrowserCommentRef {
	readonly label: string;
	readonly payload: string;
	readonly bounds: IBrowserCommentBounds;
	/** Its key in the page's tracked elements: marks and pins follow the element, not `bounds`, while the page is open. */
	readonly track?: string;
	/** The element's text, shortened: the message quotes it after the chip. */
	readonly snippet?: string;
	/** What it looked like when picked (its outline included), sent with the message. Filled in once captured. */
	image?: { readonly bytes: Uint8Array; readonly mime: string };
}

/**
 * A comment left on a page in a browser tab, waiting to be sent. It has one state: queued. Sending
 * takes it out of the queue and its pin off the page (the message in the chat is the record, and its
 * chips still find the element); a send that does not go through puts it back.
 */
export interface IBrowserComment {
	readonly id: string;
	/** The browser tab it was made in. */
	readonly viewId: string;
	/** The chat whose tools hold that tab, when one does: its composer offers the comment too. */
	readonly sessionId: string | undefined;
	readonly url: string;
	/** 1, 2, ... in its tab. */
	readonly number: number;
	readonly refs: readonly IBrowserCommentRef[];
	/** The user's words, without the chips. */
	readonly text: string;
	/** What the agent reads: the chips' blocks and the words, as the composer serialized them. */
	readonly prompt: string;
	/** What the sent message shows: the words with the chips. */
	readonly displayText: string;
	readonly mentions: readonly IAgentDisplayMention[];
	readonly at: number;
}

export type IBrowserCommentScope = { readonly viewId: string } | { readonly sessionId: string };

export type IBrowserCommentInit = Pick<IBrowserComment, 'viewId' | 'sessionId' | 'url' | 'refs' | 'text' | 'prompt' | 'displayText' | 'mentions'>;
export type IBrowserCommentPatch = Partial<Pick<IBrowserComment, 'sessionId' | 'refs' | 'text' | 'prompt' | 'displayText' | 'mentions'>>;

/** The comments ready to go, as one message: what the agent reads and what the bubble shows. */
export interface IBrowserCommentMessage {
	readonly agentText: string;
	readonly displayText: string;
	readonly mentions: IAgentDisplayMention[];
	readonly ids: readonly string[];
	/** The comments it was made from, for {@link IVoltBrowserComments.restore} when the send does not go through. */
	readonly comments: readonly IBrowserComment[];
}

export const IVoltBrowserComments = createDecorator<IVoltBrowserComments>('voltBrowserComments');

export interface IVoltBrowserComments {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Someone (a chip, the dock) asked the tab to show its queue. */
	readonly onDidRequestShow: Event<IBrowserCommentScope>;
	/** The queued comments, oldest first. */
	list(scope: IBrowserCommentScope): readonly IBrowserComment[];
	/** The comments that go with the next message: the queue. */
	pending(scope: IBrowserCommentScope): readonly IBrowserComment[];
	get(id: string): IBrowserComment | undefined;
	add(init: IBrowserCommentInit): IBrowserComment;
	update(id: string, patch: IBrowserCommentPatch): void;
	remove(id: string): void;
	/** Empties the queue of `scope`. */
	clear(scope: IBrowserCommentScope): void;
	/** The tab now belongs to chat `sessionId` (or none): its comments follow. */
	setSession(viewId: string, sessionId: string | undefined): void;
	/** `ids` (or the whole queue) as one message; they leave the queue. Undefined when there are none. */
	take(scope: IBrowserCommentScope, ids?: readonly string[]): IBrowserCommentMessage | undefined;
	/** A taken message was not sent after all: its comments wait again, with the numbers they had. */
	restore(message: IBrowserCommentMessage): void;
	show(scope: IBrowserCommentScope): void;
}

const OFFICE_FILE = /\.(xlsx|pptx|docx|pdf)$/im;

function inScope(comment: IBrowserComment, scope: IBrowserCommentScope): boolean {
	return 'viewId' in scope ? comment.viewId === scope.viewId : comment.sessionId === scope.sessionId;
}

/**
 * The comments as the message the agent gets: each numbered with its page, its element blocks and the
 * words. The bubble shows "Comment 1: <chips and words>" lines.
 */
export function formatBrowserComments(comments: readonly IBrowserComment[]): IBrowserCommentMessage {
	const pages = new Set(comments.map(comment => comment.url));
	// Comments on a file in an artifact tab (agentArtifactComments.ts) name the file, not a page.
	const onFiles = comments.every(comment => comment.viewId.startsWith('artifact:'));
	const lines = [onFiles
		? `The user left ${comments.length === 1 ? 'a comment' : `${comments.length} comments`} on ${pages.size === 1 ? [...pages][0] : 'files'}. Address ${comments.length === 1 ? 'it' : 'each one'} by changing the file itself in place, leaving everything else in it as it is${OFFICE_FILE.test([...pages].join('\n')) ? '. For Excel, PowerPoint, Word and PDF files, office_read and office_edit from the volt MCP server change the real cells, slides, paragraphs and pages' : ''}. If a comment is a question, answer it instead:`
		: pages.size === 1
			? `The user left ${comments.length === 1 ? 'a comment' : `${comments.length} comments`} on ${[...pages][0] || 'the page'} in the browser. Address each one:`
			: `The user left ${comments.length} comments on pages in the browser. Address each one:`];
	const display: string[] = [];
	const mentions: IAgentDisplayMention[] = [];
	comments.forEach((comment, index) => {
		lines.push('', `Comment ${comment.number}${pages.size > 1 ? ` (${comment.url})` : ''}:`, comment.prompt);
		// One annotation reads as itself; a batch is a numbered list.
		display.push(comments.length === 1 ? comment.displayText.trim() : `${index + 1}. ${comment.displayText.trim()}`);
		mentions.push(...comment.mentions);
	});
	return { agentText: lines.join('\n'), displayText: display.join('\n'), mentions, ids: comments.map(comment => comment.id), comments };
}

export class VoltBrowserComments extends Disposable implements IVoltBrowserComments {
	declare readonly _serviceBrand: undefined;

	private readonly comments: IBrowserComment[] = [];
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidRequestShow = this._register(new Emitter<IBrowserCommentScope>());
	readonly onDidRequestShow = this._onDidRequestShow.event;

	list(scope: IBrowserCommentScope): readonly IBrowserComment[] {
		return this.comments.filter(comment => inScope(comment, scope));
	}

	pending(scope: IBrowserCommentScope): readonly IBrowserComment[] {
		return this.list(scope);
	}

	get(id: string): IBrowserComment | undefined {
		return this.comments.find(comment => comment.id === id);
	}

	add(init: IBrowserCommentInit): IBrowserComment {
		// Numbers count up while a tab has comments waiting and start over at 1 once its queue is empty.
		const number = this.comments.filter(comment => comment.viewId === init.viewId).reduce((max, comment) => Math.max(max, comment.number), 0) + 1;
		const comment: IBrowserComment = { ...init, id: generateUuid(), number, at: Date.now() };
		this.comments.push(comment);
		this._onDidChange.fire();
		return comment;
	}

	update(id: string, patch: IBrowserCommentPatch): void {
		const index = this.comments.findIndex(comment => comment.id === id);
		if (index < 0) {
			return;
		}
		this.comments[index] = { ...this.comments[index], ...patch };
		this._onDidChange.fire();
	}

	remove(id: string): void {
		const index = this.comments.findIndex(comment => comment.id === id);
		if (index >= 0) {
			this.comments.splice(index, 1);
			this._onDidChange.fire();
		}
	}

	clear(scope: IBrowserCommentScope): void {
		const kept = this.comments.filter(comment => !inScope(comment, scope));
		if (kept.length !== this.comments.length) {
			this.comments.splice(0, this.comments.length, ...kept);
			this._onDidChange.fire();
		}
	}

	setSession(viewId: string, sessionId: string | undefined): void {
		let changed = false;
		this.comments.forEach((comment, index) => {
			if (comment.viewId === viewId && comment.sessionId !== sessionId) {
				this.comments[index] = { ...comment, sessionId };
				changed = true;
			}
		});
		if (changed) {
			this._onDidChange.fire();
		}
	}

	take(scope: IBrowserCommentScope, ids?: readonly string[]): IBrowserCommentMessage | undefined {
		const comments = ids ? this.list(scope).filter(comment => ids.includes(comment.id)) : this.pending(scope);
		if (!comments.length) {
			return undefined;
		}
		const message = formatBrowserComments(comments);
		// Sent: out of the queue, and their pins off the page.
		const taken = new Set(comments);
		this.comments.splice(0, this.comments.length, ...this.comments.filter(comment => !taken.has(comment)));
		this._onDidChange.fire();
		return message;
	}

	restore(message: IBrowserCommentMessage): void {
		const back = message.comments.filter(comment => !this.comments.some(other => other.id === comment.id));
		if (!back.length) {
			return;
		}
		// Ahead of what was added since, with the numbers they had; a comment made in the meantime
		// (numbered from 1 again in the emptied queue) takes the next free number of its tab.
		const since = this.comments.splice(0, this.comments.length);
		this.comments.push(...back);
		for (const comment of since) {
			const taken = this.comments.filter(other => other.viewId === comment.viewId).reduce((max, other) => Math.max(max, other.number), 0);
			this.comments.push(back.some(other => other.viewId === comment.viewId) && comment.number <= taken ? { ...comment, number: taken + 1 } : comment);
		}
		this._onDidChange.fire();
	}

	show(scope: IBrowserCommentScope): void {
		this._onDidRequestShow.fire(scope);
	}
}

registerSingleton(IVoltBrowserComments, VoltBrowserComments, InstantiationType.Delayed);
