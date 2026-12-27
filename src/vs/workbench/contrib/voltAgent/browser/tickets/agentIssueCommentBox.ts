/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/agentIssueFields.css';
import { $, addDisposableListener, append, EventType } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IVoltTicketRef, ticketKey, VOLT_TICKET_PROVIDER_LABELS, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { VOLT_TRACKER_CAPABILITIES } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { IAgentTrackerService } from './agentTrackers.js';

const LINE_HEIGHT = 18;
const MAX_LINES = 8;
/** The textarea's top and bottom padding and border, as agentIssueFields.css sets them. */
const BOX_CHROME = 12;

/**
 * Where a comment is written on the issue's own tracker. It is there only when the tracker takes
 * comments and is connected, and it says whose name the comment will carry.
 */
export class AgentIssueCommentBox extends Disposable {

	private readonly _onDidPost = this._register(new Emitter<void>());
	readonly onDidPost: Event<void> = this._onDidPost.event;

	private readonly root: HTMLElement;
	private readonly textarea: HTMLTextAreaElement;
	private readonly problem: HTMLElement;
	private readonly note: HTMLElement;
	private readonly button: Button;

	private ref: IVoltTicketRef | undefined;
	private key: string | undefined;
	/** The issue whose comment is on its way to the tracker. */
	private posting: string | undefined;
	/** What was typed on other issues, so going to another ticket and back loses nothing. */
	private readonly drafts = new Map<string, string>();

	constructor(
		container: HTMLElement,
		@IAgentTrackerService private readonly trackers: IAgentTrackerService,
	) {
		super();
		this.root = append(container, $('.volt-issue-comment'));
		this.textarea = append(this.root, $<HTMLTextAreaElement>('textarea.volt-issue-comment-input'));
		this.textarea.rows = 1;
		this.textarea.spellcheck = true;
		this.problem = append(this.root, $('.volt-issue-comment-problem'));
		this.problem.setAttribute('role', 'alert');
		const foot = append(this.root, $('.volt-issue-comment-foot'));
		this.note = append(foot, $('span.volt-issue-comment-note'));
		this.button = this._register(createVoltButton(foot, 'secondary'));
		this.button.element.classList.add('compact', 'volt-issue-comment-post');
		this.button.label = localize('voltIssueComment.post', "Comment");

		this._register(addDisposableListener(this.textarea, EventType.INPUT, () => {
			this.setProblem(undefined);
			this.grow();
			this.syncButton();
		}));
		this._register(addDisposableListener(this.textarea, EventType.KEY_DOWN, e => {
			if (new StandardKeyboardEvent(e).equals(KeyMod.CtrlCmd | KeyCode.Enter)) {
				e.preventDefault();
				e.stopPropagation();
				void this.post();
			}
		}));
		this._register(this.button.onDidClick(() => void this.post()));
		this._register(this.trackers.onDidChangeConnections(() => this.sync()));
		this.sync();
	}

	setIssue(ref: IVoltTicketRef | undefined): void {
		const key = ref ? ticketKey(ref) : undefined;
		if (key !== this.key) {
			if (this.key) {
				if (this.textarea.value) {
					this.drafts.set(this.key, this.textarea.value);
				} else {
					this.drafts.delete(this.key);
				}
			}
			this.textarea.value = key ? this.drafts.get(key) ?? '' : '';
			this.setProblem(undefined);
		}
		this.ref = ref;
		this.key = key;
		this.sync();
	}

	private sync(): void {
		const ref = this.ref;
		const connection = ref && VOLT_TRACKER_CAPABILITIES[ref.provider].supportsComments ? this.trackers.connectionFor(ref) : undefined;
		this.root.style.display = ref && connection ? '' : 'none';
		if (!ref || !connection) {
			return;
		}
		const tracker = VOLT_TICKET_PROVIDER_LABELS[ref.provider];
		const placeholder = localize('voltIssueComment.placeholder', "Leave a comment on {0}", tracker);
		this.textarea.placeholder = placeholder;
		this.textarea.setAttribute('aria-label', placeholder);
		const name = connection.account?.name || connection.account?.login;
		this.note.textContent = name
			? localize('voltIssueComment.postedAs', "Posted as {0} on {1}", name, tracker)
			: localize('voltIssueComment.postedOn', "Posted on {0}", tracker);
		this.textarea.readOnly = this.posting === this.key;
		this.grow();
		this.syncButton();
	}

	private syncButton(): void {
		const busy = !!this.posting && this.posting === this.key;
		this.button.enabled = !busy && !!this.textarea.value.trim();
		this.button.label = busy ? localize('voltIssueComment.posting', "Posting") : localize('voltIssueComment.post', "Comment");
	}

	/** One line when empty, growing with the text up to eight; past that the box scrolls. */
	private grow(): void {
		this.textarea.style.height = 'auto';
		const wanted = Math.max(LINE_HEIGHT + BOX_CHROME, this.textarea.scrollHeight + 2);
		const most = LINE_HEIGHT * MAX_LINES + BOX_CHROME;
		this.textarea.style.height = `${Math.min(wanted, most)}px`;
		this.textarea.style.overflowY = wanted > most ? 'auto' : 'hidden';
	}

	private setProblem(message: string | undefined): void {
		this.problem.textContent = message ?? '';
		this.problem.classList.toggle('shown', !!message);
	}

	private async post(): Promise<void> {
		const ref = this.ref;
		const key = this.key;
		const body = this.textarea.value.trim();
		if (!ref || !key || !body || this.posting) {
			return;
		}
		this.posting = key;
		this.setProblem(undefined);
		this.sync();
		let failure: string | undefined;
		try {
			await this.trackers.addComment(ref, body, 'user');
		} catch (err) {
			failure = voltTicketErrorMessage(err) || localize('voltIssueComment.failed', "The comment could not be posted.");
		}
		this.posting = undefined;
		if (this._store.isDisposed) {
			return;
		}
		const shown = this.key === key;
		if (failure === undefined) {
			// The text goes only now that the tracker has it.
			this.drafts.delete(key);
			if (shown) {
				this.textarea.value = '';
			}
			this._onDidPost.fire();
			this.trackers.readIssue(ref, true).then(undefined, () => { /* The page shows a read's failure itself. */ });
		} else if (shown) {
			this.setProblem(failure);
		}
		this.sync();
	}
}
