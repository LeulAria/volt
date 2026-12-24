/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isTicketRef, IVoltTicket, IVoltTicketRef, IVoltTicketSummary, ticketKey, VoltTicketState } from '../../../../platform/voltTickets/common/voltTickets.js';

/**
 * The rules behind "this chat works on that ticket": the link a chat keeps, which chats belong
 * together (the same ticket, or one started from the other), and what a spun-off chat is told.
 */

export type AgentTicketLinkSource = 'user' | 'agent' | 'inherited';

/** The ticket a chat works on. A chat has one: linking another replaces it. */
export interface IAgentTicketLink {
	readonly key: string;
	readonly ref: IVoltTicketRef;
	readonly linkedAt: number;
	readonly source: AgentTicketLinkSource;
	/** The chat it was inherited from. */
	readonly from?: string;
	/** The last read, without its comments; the description is kept short. */
	readonly snapshot?: IAgentTicketSnapshot;
	readonly readAt?: number;
	/** Why the last read failed. */
	readonly problem?: string;
}

export interface IAgentTicketSnapshot extends IVoltTicketSummary {
	readonly excerpt: string;
	readonly commentCount: number;
	readonly branchName?: string;
}

export const TICKET_EXCERPT_CHARS = 600;

export function toTicketSnapshot(ticket: IVoltTicket): IAgentTicketSnapshot {
	const excerpt = ticket.body.replace(/\s+/g, ' ').trim();
	return {
		key: ticket.key, ref: ticket.ref, label: ticket.label, title: ticket.title, url: ticket.url, state: ticket.state, stateName: ticket.stateName,
		assignees: ticket.assignees, labels: ticket.labels, ...(ticket.updatedAt !== undefined ? { updatedAt: ticket.updatedAt } : {}),
		excerpt: excerpt.length > TICKET_EXCERPT_CHARS ? `${excerpt.slice(0, TICKET_EXCERPT_CHARS - 1)}…` : excerpt,
		commentCount: ticket.commentCount,
		...(ticket.branchName ? { branchName: ticket.branchName } : {}),
	};
}

export function sameTicketSnapshot(a: IAgentTicketSnapshot | undefined, b: IAgentTicketSnapshot | undefined): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** What the store file holds: one link per chat. */
export function parseTicketLinks(raw: string | undefined): Map<string, IAgentTicketLink> {
	const links = new Map<string, IAgentTicketLink>();
	if (!raw) {
		return links;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return links;
	}
	const chats = (parsed as { chats?: unknown } | undefined)?.chats;
	if (!chats || typeof chats !== 'object') {
		return links;
	}
	for (const [sessionId, value] of Object.entries(chats as Record<string, unknown>)) {
		const link = value as Partial<IAgentTicketLink> | undefined;
		if (link && isTicketRef(link.ref)) {
			links.set(sessionId, {
				key: ticketKey(link.ref),
				ref: link.ref,
				linkedAt: typeof link.linkedAt === 'number' ? link.linkedAt : 0,
				source: link.source === 'agent' || link.source === 'inherited' ? link.source : 'user',
				...(typeof link.from === 'string' ? { from: link.from } : {}),
				...(link.snapshot && typeof link.snapshot.title === 'string' ? { snapshot: link.snapshot } : {}),
				...(typeof link.readAt === 'number' ? { readAt: link.readAt } : {}),
				...(typeof link.problem === 'string' ? { problem: link.problem } : {}),
			});
		}
	}
	return links;
}

export function serializeTicketLinks(links: ReadonlyMap<string, IAgentTicketLink>): string {
	return JSON.stringify({ version: 1, chats: Object.fromEntries(links) }, undefined, '\t');
}

/** How a chat is tied to the one on screen. */
export type LinkedChatRelation = 'parent' | 'child' | 'ticket';

export interface ILinkedChat {
	readonly id: string;
	readonly relation: LinkedChatRelation;
}

export interface IChatOrigin {
	readonly id: string;
	readonly by?: string;
}

/**
 * The chats that belong with `sessionId`: the one it was started from, the ones started from it,
 * then every other chat on its ticket. `exists` drops deleted chats.
 */
export function linkedChats(sessionId: string, links: ReadonlyMap<string, IAgentTicketLink>, origins: readonly IChatOrigin[], exists: (id: string) => boolean): ILinkedChat[] {
	const out: ILinkedChat[] = [];
	const seen = new Set<string>([sessionId]);
	const add = (id: string | undefined, relation: LinkedChatRelation) => {
		if (id && !seen.has(id) && exists(id)) {
			seen.add(id);
			out.push({ id, relation });
		}
	};
	add(origins.find(origin => origin.id === sessionId)?.by, 'parent');
	for (const origin of origins) {
		if (origin.by === sessionId) {
			add(origin.id, 'child');
		}
	}
	const key = links.get(sessionId)?.key;
	if (key) {
		for (const [id, link] of links) {
			if (link.key === key) {
				add(id, 'ticket');
			}
		}
	}
	return out;
}

export function ticketStateWord(state: VoltTicketState): string {
	return state === 'started' ? 'in progress' : state;
}

export interface ISpinOffBrief {
	/** What the user asked the new chat to do. */
	readonly task: string;
	readonly parentTitle: string;
	readonly parentId: string;
	/** The ticket block, when the chats share a ticket. */
	readonly ticketBlock?: string;
	/** The parent chat's digest: what it was asked, did and last said. */
	readonly digest?: string;
	/** Where the new chat works, said in a sentence. */
	readonly where: string;
}

/**
 * What a chat spun off from another knows before the user says what it is for: where it came from,
 * where it works, the ticket and what the other chat did. Sent with its first message.
 */
export function spinOffContext(brief: Omit<ISpinOffBrief, 'task'>): string {
	const title = brief.parentTitle.replace(/["<>\n\r]/g, ' ');
	const parts = [
		`<spun_off_from title="${title}" thread_id="${brief.parentId}">`,
		`The user opened this chat from the chat "${title}" for a new piece of work: their message is the task. ${brief.where} Keep to that task; when something belongs to the other chat, say so instead of doing it here (thread_send reaches it).`,
	];
	if (brief.ticketBlock) {
		parts.push('', brief.ticketBlock);
	}
	if (brief.digest) {
		parts.push('', 'What that chat was asked, did and last said, for background (thread_read reads any turn in full):', brief.digest);
	}
	parts.push('</spun_off_from>');
	return parts.join('\n');
}

/**
 * What a chat spun off from another is sent: the task first (its own words), then where it works,
 * the ticket, and what the chat it came from has done, so nothing has to be explained twice.
 */
export function spinOffPrompt(brief: ISpinOffBrief): string {
	const parts = [
		brief.task.trim(),
		`This chat was spun off from the chat "${brief.parentTitle.replace(/["\n\r]/g, ' ')}" (thread_id ${brief.parentId}) to do the task above as its own piece of work. ${brief.where} Keep to this task; when something belongs to the other chat, say so instead of doing it here (thread_send reaches it).`,
	];
	if (brief.ticketBlock) {
		parts.push(brief.ticketBlock);
	}
	if (brief.digest) {
		parts.push(`<spun_off_from title="${brief.parentTitle.replace(/["<>\n\r]/g, ' ')}" thread_id="${brief.parentId}">\nWhat that chat was asked, did and last said, for background (thread_read reads any turn in full):\n${brief.digest}\n</spun_off_from>`);
	}
	return parts.join('\n\n');
}

/**
 * Where a ticket stands from its chats, most urgent first: one is waiting on the user (an approval
 * or a question), one finished with a reply the user has not read, one is working, or they are idle.
 */
export type TicketActivity = 'needsYou' | 'review' | 'working' | 'idle' | 'none';

export interface ITicketChatState {
	readonly status: string;
	readonly attention?: string;
	readonly unread?: boolean;
	readonly turnCount: number;
}

export function ticketActivity(chats: readonly ITicketChatState[]): TicketActivity {
	if (!chats.length) {
		return 'none';
	}
	if (chats.some(chat => chat.attention)) {
		return 'needsYou';
	}
	if (chats.some(chat => chat.unread && chat.turnCount > 0 && chat.status !== 'running')) {
		return 'review';
	}
	if (chats.some(chat => chat.status === 'running')) {
		return 'working';
	}
	return 'idle';
}

/** Lists put the tickets that need the user first, then the ones being worked on. */
export const TICKET_ACTIVITY_RANK: Record<TicketActivity, number> = { needsYou: 0, review: 1, working: 2, idle: 3, none: 4 };

/**
 * How far the work on a ticket has come, from what Volt can see: no chat yet, a chat on it, a pull
 * request open, one merged, and the ticket closed in its tracker (done or canceled). Each step is
 * done, the current one, or still to come, so a ticket reads as "done or not" at a glance.
 */
export type TicketStage = 'todo' | 'working' | 'review' | 'merged' | 'done';
export type TicketStepState = 'done' | 'current' | 'todo';

export interface ITicketProgressInput {
	/** The tracker's state, normalized. */
	readonly state: 'open' | 'started' | 'done' | 'canceled';
	readonly chats: number;
	/** States of the pull requests the ticket's chats opened. */
	readonly pullRequests: readonly ('open' | 'draft' | 'merged' | 'closed')[];
}

export interface ITicketProgress {
	readonly stage: TicketStage;
	readonly steps: readonly { readonly id: 'chat' | 'pullRequest' | 'merged' | 'closed'; readonly state: TicketStepState }[];
}

export function ticketProgress(input: ITicketProgressInput): ITicketProgress {
	const closed = input.state === 'done' || input.state === 'canceled';
	const merged = input.pullRequests.includes('merged');
	const reviewing = input.pullRequests.some(state => state === 'open' || state === 'draft');
	const stage: TicketStage = closed ? 'done' : merged ? 'merged' : reviewing ? 'review' : input.chats ? 'working' : 'todo';
	const order: TicketStage[] = ['todo', 'working', 'review', 'merged', 'done'];
	const at = order.indexOf(stage);
	const step = (id: ITicketProgress['steps'][number]['id'], reachedAt: number): ITicketProgress['steps'][number] =>
		({ id, state: at > reachedAt || (at === reachedAt && stage === 'done') ? 'done' : at === reachedAt ? 'current' : 'todo' });
	return { stage, steps: [step('chat', 1), step('pullRequest', 2), step('merged', 3), step('closed', 4)] };
}

//#region The ticket workflow (Fleet's Issues tab)

/**
 * The steps every ticket goes through in Volt, in order: waiting in the backlog, an agent building,
 * the agent testing its work, the user reviewing it, a pull request open, and done (merged or closed
 * in the tracker). Fleet's Issues tab groups and draws tickets by these, Linear-style.
 */
export type TicketWorkflowStage = 'backlog' | 'agent' | 'test' | 'review' | 'pr' | 'done';
export const TICKET_WORKFLOW_STAGES: readonly TicketWorkflowStage[] = ['backlog', 'agent', 'test', 'review', 'pr', 'done'];

/** The list's groups, most urgent first: what waits on the user leads. */
export type TicketWorkflowGroup = 'needsYou' | 'working' | 'inPr' | 'backlog' | 'done';
export const TICKET_WORKFLOW_GROUPS: readonly TicketWorkflowGroup[] = ['needsYou', 'working', 'inPr', 'backlog', 'done'];

/**
 * Why a ticket waits on the user: an agent asks for access or an answer, finished work to review,
 * a run that stopped, a pull request whose checks failed or whose reviewers asked for changes, or
 * one ready to merge.
 */
export type TicketWaitReason = 'approval' | 'question' | 'review' | 'stopped' | 'checksFailed' | 'changesRequested' | 'conflicts' | 'mergeable';

export interface ITicketWorkflowChat {
	readonly status: string;
	readonly attention?: string;
	readonly turnCount: number;
	/** The running turn is testing (see {@link looksLikeTesting}). */
	readonly testing?: boolean;
}

export interface ITicketWorkflowPullRequest {
	readonly state: 'open' | 'draft' | 'merged' | 'closed';
	readonly checks?: 'success' | 'failure' | 'pending' | 'none';
	readonly reviewDecision?: 'approved' | 'changesRequested' | 'reviewRequired' | 'none';
	readonly mergeable?: 'mergeable' | 'conflicting' | 'unknown';
}

export interface ITicketWorkflowInput {
	/** The tracker's state, normalized. */
	readonly state: VoltTicketState;
	readonly chats: readonly ITicketWorkflowChat[];
	readonly pullRequests: readonly ITicketWorkflowPullRequest[];
}

export interface ITicketWorkflow {
	readonly stage: TicketWorkflowStage;
	readonly group: TicketWorkflowGroup;
	readonly wait?: TicketWaitReason;
	/** One entry per stage, in order: behind it, the one it is at, or still to come. */
	readonly steps: readonly { readonly stage: TicketWorkflowStage; readonly state: TicketStepState }[];
}

/** What a running chat says it is doing reads like a test run. */
export function looksLikeTesting(summary: string | undefined): boolean {
	return !!summary && /\b(tests?|testing|specs?|vitest|jest|mocha|pytest|playwright|cypress|e2e|go test|cargo test|browser check)\b/i.test(summary);
}

function workflowSteps(stage: TicketWorkflowStage): ITicketWorkflow['steps'] {
	const at = TICKET_WORKFLOW_STAGES.indexOf(stage);
	return TICKET_WORKFLOW_STAGES.map((item, index) => ({
		stage: item,
		state: index < at || stage === 'done' ? 'done' : index === at ? 'current' : 'todo',
	}));
}

export function ticketWorkflow(input: ITicketWorkflowInput): ITicketWorkflow {
	const result = (stage: TicketWorkflowStage, group: TicketWorkflowGroup, wait?: TicketWaitReason): ITicketWorkflow =>
		({ stage, group, ...(wait ? { wait } : {}), steps: workflowSteps(stage) });
	const chats = input.chats.filter(chat => chat.turnCount > 0 || chat.status === 'running');
	const running = chats.filter(chat => chat.status === 'running');
	const asking = chats.find(chat => chat.attention);

	if (input.state === 'done' || input.state === 'canceled' || input.pullRequests.some(pr => pr.state === 'merged')) {
		return result('done', 'done');
	}

	const open = input.pullRequests.filter(pr => pr.state === 'open' || pr.state === 'draft');
	if (open.length) {
		if (asking) {
			return result('pr', 'needsYou', asking.attention === 'question' ? 'question' : 'approval');
		}
		// An agent at work on the pull request (fixing checks or comments) is not waiting on anyone.
		if (running.length) {
			return result('pr', 'inPr');
		}
		if (open.some(pr => pr.checks === 'failure')) {
			return result('pr', 'needsYou', 'checksFailed');
		}
		if (open.some(pr => pr.reviewDecision === 'changesRequested')) {
			return result('pr', 'needsYou', 'changesRequested');
		}
		if (open.some(pr => pr.mergeable === 'conflicting')) {
			return result('pr', 'needsYou', 'conflicts');
		}
		const ready = open.some(pr => pr.state === 'open' && pr.checks !== 'pending' && pr.checks !== 'failure' && pr.reviewDecision !== 'reviewRequired' && pr.mergeable !== 'conflicting');
		return result('pr', 'inPr', ready ? 'mergeable' : undefined);
	}

	if (!chats.length) {
		return result('backlog', 'backlog');
	}
	if (asking) {
		return result(asking.testing ? 'test' : 'agent', 'needsYou', asking.attention === 'question' ? 'question' : 'approval');
	}
	if (running.length) {
		return result(running.some(chat => chat.testing) ? 'test' : 'agent', 'working');
	}
	// Every chat has stopped: the newest outcome decides. A failed or interrupted run needs a look;
	// a finished one is work to review before it becomes a pull request.
	if (chats.every(chat => chat.status === 'error' || chat.status === 'cancelled' || chat.status === 'interrupted')) {
		return result('agent', 'needsYou', 'stopped');
	}
	return result('review', 'needsYou', 'review');
}

/** The order tickets are listed in within a group: the most urgent wait first, then the furthest along. */
export const TICKET_WAIT_RANK: Record<TicketWaitReason, number> = { approval: 0, question: 1, checksFailed: 2, conflicts: 3, changesRequested: 4, stopped: 5, review: 6, mergeable: 7 };

//#endregion
