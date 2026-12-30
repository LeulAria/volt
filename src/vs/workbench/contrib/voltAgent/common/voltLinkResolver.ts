/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VoltLink } from '../../../../platform/voltLinks/common/voltLinks.js';
import { isTicketRef, IVoltTicketRef } from '../../../../platform/voltTickets/common/voltTickets.js';

/** What this window knows, for deciding where a link goes. */
export interface IVoltLinkState {
	/** The chats are loaded: before that, a missing chat may only be one not read yet. */
	readonly ready: boolean;
	/** This computer (`environmentId`); undefined when it has no agent server to ask. */
	readonly ownEnv: string | undefined;
	readonly activeProject: string | undefined;
	hasProject(id: string): boolean;
	/** The chat, with the project it runs in, or the folder it ran in when that project is closed. */
	chat(id: string): { readonly project?: string; readonly folder?: string } | undefined;
}

export type VoltLinkStep =
	/** The chats are not loaded yet: ask again when they are. */
	| { readonly kind: 'wait' }
	| { readonly kind: 'otherComputer'; readonly env: string }
	| { readonly kind: 'missing'; readonly what: 'chat' | 'project'; readonly project?: string }
	/** `reopenFolder`: the chat's project is closed, so its folder is opened first. `chat`: shown before the target. */
	| { readonly kind: 'open'; readonly project?: string; readonly reopenFolder?: string; readonly chat?: string };

/** The next step for a link. Pure: it only says where to go, and a link can ask for nothing else. */
export function resolveVoltLink(link: VoltLink, state: IVoltLinkState): VoltLinkStep {
	if (link.env && state.ownEnv && link.env !== state.ownEnv) {
		return { kind: 'otherComputer', env: link.env };
	}
	if (!state.ready) {
		return { kind: 'wait' };
	}
	const inChat = (id: string): VoltLinkStep | undefined => {
		const chat = state.chat(id);
		return chat && {
			kind: 'open',
			chat: id,
			...(chat.project ? { project: chat.project } : chat.folder ? { reopenFolder: chat.folder } : {}),
		};
	};
	switch (link.kind) {
		case 'session':
			return inChat(link.id) ?? { kind: 'missing', what: 'chat' };
		case 'file': {
			const known = link.project && state.hasProject(link.project) ? link.project : undefined;
			const chat = link.chat ? inChat(link.chat) : undefined;
			if (chat) {
				return chat;
			}
			if (known) {
				return { kind: 'open', project: known };
			}
			if (link.project || link.chat) {
				return { kind: 'missing', what: link.project ? 'project' : 'chat' };
			}
			return state.activeProject ? { kind: 'open', project: state.activeProject } : { kind: 'missing', what: 'project' };
		}
		case 'project':
			return state.hasProject(link.id) ? { kind: 'open', project: link.id } : { kind: 'missing', what: 'project' };
		case 'artifact':
		case 'ticket':
		case 'pr':
		case 'note':
		case 'automation':
		case 'memory':
		case 'skill':
		case 'inbox':
			return { kind: 'open' };
	}
}

/**
 * The ticket a link names. Its key is `scope#id` for the trackers whose ids repeat per repository
 * (`owner/repo#12`), the bare id for the others. Jira keys carry no site: `jiraSite` is the connected one.
 */
export function voltLinkTicketRef(tracker: string, key: string, jiraSite?: string): IVoltTicketRef | undefined {
	const at = key.lastIndexOf('#');
	const scope = at > 0 ? key.slice(0, at) : undefined;
	const host = { github: 'github.com', gitlab: 'gitlab.com', linear: 'linear.app', trello: 'trello.com', merge: 'merge.dev', jira: jiraSite }[tracker];
	const ref = { provider: tracker, host, ...(scope ? { scope } : {}), id: key.slice(at + 1) };
	return isTicketRef(ref) ? ref : undefined;
}
