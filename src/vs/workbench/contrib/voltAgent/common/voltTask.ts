/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { VoltPrState } from '../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { IAgentSessionMeta } from '../../../services/voltRuntime/common/history/agentHistory.js';
import { IThreadChannelSource, IThreadOrigin } from '../../../services/voltRuntime/common/orchestration/agentFleet.js';
import { IAgentPrLink, visibleLinks } from './agentPullRequests.js';
import { AgentHomeSessionStatus, sessionPrimaryStatus } from './agentSessionStatus.js';
import { IAgentTicketLink } from './agentTickets.js';

/**
 * A task: a root chat plus what is known about it. A read-only projection over the chat's history
 * record and the services that hold the rest; nothing here is stored, and the id is the chat's.
 */

export type VoltTaskSource =
	/** Typed in Volt. */
	| { readonly kind: 'prompt' }
	| { readonly kind: 'ticket'; readonly key: string; readonly label: string; readonly title?: string; readonly url?: string }
	| IThreadChannelSource
	| { readonly kind: 'automation'; readonly id: string; readonly name: string }
	| { readonly kind: 'link'; readonly url: string };

export interface IVoltTaskWorkers {
	/** The root chat, which is the task's own id. */
	readonly chat: string;
	readonly model?: string;
	readonly subagents: readonly string[];
	/** The same prompt sent to several models: each run is a task of its own, tied by this group. */
	readonly runGroup?: IVoltTaskRunGroup;
}

export interface IVoltTaskRunGroup {
	readonly id: string;
	readonly title: string;
	/** Every run's chat, this one included. */
	readonly chats: readonly string[];
}

export interface IVoltTaskProject {
	readonly id: string;
	readonly name: string;
}

export interface IVoltTaskPlace {
	readonly project?: IVoltTaskProject;
	/** The first is the one it works in. */
	readonly folders: readonly string[];
	readonly worktree?: { readonly path: string; readonly branch?: string };
	/** The cloud machine it ran on; absent for this computer. */
	readonly machine?: { readonly id: string; readonly label: string };
}

export interface IVoltTaskPullRequest {
	readonly key: string;
	readonly number: number;
	readonly url: string;
	/** Absent until the first read of the pull request. */
	readonly title?: string;
	readonly state?: VoltPrState;
}

/** What came out so far. What one turn did is in `IVoltTaskResult` (voltTaskResult.ts). */
export interface IVoltTaskOutcome {
	readonly pullRequests: readonly IVoltTaskPullRequest[];
	readonly artifacts: number;
}

export interface IVoltTask {
	/** The root chat's id. */
	readonly id: string;
	readonly title: string;
	readonly state: AgentHomeSessionStatus;
	/** The second line: why it needs the user, else what it is doing or how its last reply starts. */
	readonly detail?: string;
	readonly source: VoltTaskSource;
	readonly workers: IVoltTaskWorkers;
	readonly place: IVoltTaskPlace;
	readonly result: IVoltTaskOutcome;
}

/** What the projection asks the rest of Volt. A lookup a host does not have is left out. */
export interface IVoltTaskLookups {
	ticket?(chatId: string): Pick<IAgentTicketLink, 'key' | 'ref' | 'snapshot'> | undefined;
	pullRequests?(chatId: string): readonly IAgentPrLink[] | undefined;
	artifactCount?(chatId: string): number;
	origin?(chatId: string): IThreadOrigin | undefined;
	/** The automation whose run started the chat. */
	automation?(chatId: string): { readonly id: string; readonly name: string } | undefined;
	/** The link the chat was started from. */
	link?(chatId: string): string | undefined;
	runGroup?(chatId: string): IVoltTaskRunGroup | undefined;
	subagents?(chatId: string): readonly string[];
	project?(session: IAgentSessionMeta): IVoltTaskProject | undefined;
}

/** The task a chat is, or undefined for a subagent's chat: that is a worker of its root chat's task. */
export function projectVoltTask(session: IAgentSessionMeta, deps: IVoltTaskLookups): IVoltTask | undefined {
	if (session.subagent) {
		return undefined;
	}
	const detail = taskDetail(session);
	const runGroup = deps.runGroup?.(session.id);
	return {
		id: session.id,
		title: session.title,
		state: sessionPrimaryStatus(session),
		...(detail ? { detail } : {}),
		source: taskSource(session.id, deps),
		workers: {
			chat: session.id,
			...(session.model ? { model: session.model } : {}),
			subagents: deps.subagents?.(session.id) ?? [],
			...(runGroup ? { runGroup } : {}),
		},
		place: taskPlace(session, deps),
		result: {
			pullRequests: visibleLinks(deps.pullRequests?.(session.id)).map(taskPullRequest),
			artifacts: deps.artifactCount?.(session.id) ?? 0,
		},
	};
}

/** What started the chat outranks what was attached to it later: a Slack thread that got a ticket still came from Slack. */
function taskSource(chatId: string, deps: IVoltTaskLookups): VoltTaskSource {
	const channel = deps.origin?.(chatId)?.source;
	if (channel) {
		return channel;
	}
	const automation = deps.automation?.(chatId);
	if (automation) {
		return { kind: 'automation', id: automation.id, name: automation.name };
	}
	const ticket = deps.ticket?.(chatId);
	if (ticket) {
		return { kind: 'ticket', key: ticket.key, label: ticket.snapshot?.label ?? ticket.ref.id, ...(ticket.snapshot ? { title: ticket.snapshot.title, url: ticket.snapshot.url } : {}) };
	}
	const url = deps.link?.(chatId);
	return url ? { kind: 'link', url } : { kind: 'prompt' };
}

function taskDetail(session: IAgentSessionMeta): string | undefined {
	switch (session.attention) {
		case 'approval': return localize('voltTask.detail.approval', "Waiting for your approval");
		case 'question': return localize('voltTask.detail.question', "Waiting for your answer");
		case undefined: break;
		default: {
			const unexpected: never = session.attention;
			return unexpected;
		}
	}
	switch (session.status) {
		// A failed run's summary is its error.
		case 'error': return session.summary || localize('voltTask.detail.failed', "Failed");
		case 'interrupted': return localize('voltTask.detail.interrupted', "Interrupted");
		case 'cancelled': return localize('voltTask.detail.stopped', "Stopped");
		case 'running': return session.summary || session.lastPrompt;
		case 'done':
		case 'idle': return session.summary;
		default: {
			const unexpected: never = session.status;
			return unexpected;
		}
	}
}

function taskPlace(session: IAgentSessionMeta, deps: IVoltTaskLookups): IVoltTaskPlace {
	const project = deps.project?.(session);
	const folders = session.workspaceFolders?.length ? session.workspaceFolders : session.workspaceFolder ? [session.workspaceFolder] : [];
	return {
		...(project ? { project } : {}),
		folders,
		...(session.worktreePath ? { worktree: { path: session.worktreePath, ...(session.worktreeBranch ? { branch: session.worktreeBranch } : {}) } } : {}),
		...(session.machine ? { machine: session.machine } : {}),
	};
}

function taskPullRequest(link: IAgentPrLink): IVoltTaskPullRequest {
	return { key: link.key, number: link.number, url: link.url, ...(link.snapshot ? { title: link.snapshot.title, state: link.snapshot.state } : {}) };
}
