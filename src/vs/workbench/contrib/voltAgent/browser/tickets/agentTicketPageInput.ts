/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { isTicketRef, IVoltTicketRef } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IEditorSerializer, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

export const OPEN_TICKET_PAGE_COMMAND_ID = 'volt.ticket.openPage';
/** Opens the ticket page on the ticket a chat is linked to (`sessionId`): the chat sidebar's ticket row. */
export const OPEN_CHAT_TICKET_PAGE_COMMAND_ID = 'volt.ticket.openPageForChat';
export const AGENT_TICKET_PAGE_EDITOR_ID = 'workbench.editor.voltTicketPage';
const AGENT_TICKET_PAGE_INPUT_ID = 'workbench.input.voltTicketPage';

/** Which ticket the page shows, and the project a chat on it starts in. */
export interface IAgentTicketPageTarget {
	readonly ref: IVoltTicketRef;
	readonly root?: URI;
	readonly projectName?: string;
	/** The ticket alone, without the Tickets list, beside the chat sidebar (opened from a ticket's group there). */
	readonly detailOnly?: boolean;
}

/**
 * The ticket page: every ticket in a list, one of them in full, and the chats working on it. A page
 * of the agent window like Fleet, and one page: opening another ticket shows it in the same tab.
 */
export class AgentTicketPageInput extends EditorInput {

	static readonly TypeID = AGENT_TICKET_PAGE_INPUT_ID;
	static readonly EditorID = AGENT_TICKET_PAGE_EDITOR_ID;

	readonly resource = URI.from({ scheme: Schemas.voltTicket, path: 'ticket' });

	private readonly _onDidChangeTarget = this._register(new Emitter<void>());
	readonly onDidChangeTarget = this._onDidChangeTarget.event;

	/** Without a target the page lists issues: the place picked in its navigator. */
	constructor(private _target: IAgentTicketPageTarget | undefined) {
		super();
	}

	private _crumbs: readonly IAgentTicketCrumb[] = [];
	private _home: (() => void) | undefined;

	/** The title bar's trail after "Tickets": the ticket, then the chat open in the page. */
	get crumbs(): readonly IAgentTicketCrumb[] {
		return this._crumbs;
	}

	/** "Tickets" in the title bar goes here (Fleet's Tickets tab). */
	get home(): (() => void) | undefined {
		return this._home;
	}

	setTrail(crumbs: readonly IAgentTicketCrumb[], home: (() => void) | undefined): void {
		if (crumbs.length === this._crumbs.length && crumbs.every((crumb, index) => crumb.label === this._crumbs[index].label && !crumb.run === !this._crumbs[index].run)) {
			this._crumbs = crumbs;
			this._home = home;
			return;
		}
		this._crumbs = crumbs;
		this._home = home;
		this._onDidChangeLabel.fire();
	}

	get target(): IAgentTicketPageTarget | undefined {
		return this._target;
	}

	setTarget(target: IAgentTicketPageTarget | undefined): void {
		this._target = target;
		this._onDidChangeTarget.fire();
		this._onDidChangeLabel.fire();
	}

	override get typeId(): string {
		return AgentTicketPageInput.TypeID;
	}

	override get editorId(): string | undefined {
		return AgentTicketPageInput.EditorID;
	}

	override getName(): string {
		return localize('voltTicket.page.title', "Issues");
	}

	override getIcon(): ThemeIcon {
		return Codicon.issues;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof AgentTicketPageInput;
	}
}

export interface IAgentTicketCrumb {
	readonly label: string;
	readonly run?: () => void;
}

/** The trail of the ticket page (undefined for any other editor), for the title bar. */
export function ticketsTrail(editor: { readonly typeId: string } | undefined): { readonly crumbs: readonly IAgentTicketCrumb[]; readonly home: (() => void) | undefined } | undefined {
	return editor instanceof AgentTicketPageInput ? editor : undefined;
}

export class AgentTicketPageInputSerializer implements IEditorSerializer {
	canSerialize(input: EditorInput): boolean {
		return input instanceof AgentTicketPageInput;
	}
	serialize(input: EditorInput): string | undefined {
		if (!(input instanceof AgentTicketPageInput)) {
			return undefined;
		}
		if (!input.target) {
			return JSON.stringify({});
		}
		const { ref, root, projectName, detailOnly } = input.target;
		return JSON.stringify({ ref, ...(root ? { root: root.toJSON() } : {}), ...(projectName ? { projectName } : {}), ...(detailOnly ? { detailOnly } : {}) });
	}
	deserialize(instantiationService: IInstantiationService, raw: string): EditorInput | undefined {
		try {
			const parsed = JSON.parse(raw) as { ref?: unknown; root?: UriComponents; projectName?: unknown; detailOnly?: unknown };
			if (!isTicketRef(parsed.ref)) {
				return instantiationService.createInstance(AgentTicketPageInput, undefined);
			}
			return instantiationService.createInstance(AgentTicketPageInput, {
				ref: parsed.ref,
				...(parsed.root ? { root: URI.revive(parsed.root) } : {}),
				...(typeof parsed.projectName === 'string' ? { projectName: parsed.projectName } : {}),
				...(parsed.detailOnly === true ? { detailOnly: true } : {}),
			});
		} catch {
			return undefined;
		}
	}
}
