/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IVoltWindowScopeService } from './voltWindowScope.js';

/**
 * When a chat editor in this window goes to the window that owns its chat. Only opening a chat
 * here does: a chat already showing in an editor stays put however it is activated later (a click
 * in it, an approval answered, another editor group focused), whatever the scopes say by then.
 * A chat started in an editor here, before it was saved, is this window's once it is saved, even
 * when this window was not the first to write it.
 */
export class VoltChatWindowOwnership {

	/** The chat each editor showed when it was checked. */
	private readonly checked = new WeakMap<object, string>();
	/** New chats started in an editor here, not saved yet. */
	private readonly startedHere = new Set<string>();

	constructor(
		private readonly windowScope: IVoltWindowScopeService,
		private readonly isSaved: (sessionId: string) => boolean,
	) { }

	/** An editor showing `sessionId` became active: true when the chat was just opened here and another window has it. */
	shouldSendAway(editor: object, sessionId: string): boolean {
		if (this.checked.get(editor) === sessionId) {
			return false; // already showing here
		}
		this.checked.set(editor, sessionId);
		if (this.windowScope.showsSession(sessionId)) {
			return false;
		}
		if (!this.isSaved(sessionId)) {
			this.startedHere.add(sessionId);
			return false;
		}
		return !!sessionId;
	}

	/** History changed: chats started here that are saved now and no other window holds are this window's. */
	claimStarted(): void {
		for (const sessionId of [...this.startedHere]) {
			if (!this.isSaved(sessionId)) {
				continue;
			}
			this.startedHere.delete(sessionId);
			if (!this.windowScope.showsSession(sessionId) && !this.windowScope.heldElsewhere(sessionId)) {
				this.windowScope.claimSession(sessionId);
			}
		}
	}
}
