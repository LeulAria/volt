/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * "Needs you": every chat that is stopped until the user does something (an approval, a question,
 * a run that failed), across all chats, the longest wait first.
 *
 * This module is pure: plain inputs in, rows out. The window service (agentFleetBoardService.ts)
 * gathers the inputs from the history, the orchestrator and the runtime.
 */

export type NeedsYouKind = 'approval' | 'question' | 'failed';

export interface INeedsYouOption {
	readonly id: string;
	readonly label: string;
}

export interface INeedsYouItem {
	/** Unique among the items of one build. */
	readonly key: string;
	readonly kind: NeedsYouKind;
	/** The chat to open. */
	readonly chatId: string;
	readonly title: string;
	readonly project: string;
	/** One line: the question, the approval's action and resource, the error. Empty when not known. */
	readonly detail: string;
	/** When the wait began. */
	readonly since: number;
	/** The approval or question request to answer; absent when only the chat can answer. */
	readonly requestId?: string;
	/** A question that one click answers: its id and its choices. */
	readonly questionId?: string;
	readonly options?: readonly INeedsYouOption[];
	/** The approval's risk level, as the runtime rated it. */
	readonly risk?: string;
	/** A failed item whose run was cut short (a restart, a crash) and did not fail by itself. */
	readonly interrupted?: boolean;
}

/** What one chat contributes, as the history and the orchestrator know it. */
export interface INeedsYouChat {
	readonly id: string;
	readonly title: string;
	readonly project: string;
	readonly archived?: boolean;
	readonly subagent?: boolean;
	/** The chat that started it: a subagent's request also explains why its parent waits. */
	readonly parentId?: string;
	/** The user put it away (settled or snoozed): its failed run is not news. */
	readonly dismissed?: boolean;
	/** The chat's state: only `failed` and `interrupted` matter here. */
	readonly state?: string;
	/** What the chat is known to wait for when its request is not at hand. */
	readonly attention?: 'approval' | 'question';
	/** The inputs its running turn waits for, with when each was asked. */
	readonly inputs?: readonly { readonly id: string; readonly kind: 'approval' | 'question'; readonly at: number }[];
	/** When its last run ended, else when it was last active. */
	readonly lastAt?: number;
	readonly error?: string;
}

export interface INeedsYouApproval {
	readonly id: string;
	readonly chatId: string;
	readonly action: string;
	readonly resource: string;
	readonly reason?: string;
	readonly risk?: string;
	readonly createdAt: number;
}

export interface INeedsYouQuestion {
	readonly id: string;
	readonly prompt: string;
	readonly options: readonly INeedsYouOption[];
	readonly multiple: boolean;
}

export interface INeedsYouQuestionRequest {
	readonly id: string;
	readonly chatId: string;
	readonly questions: readonly INeedsYouQuestion[];
}

export interface INeedsYouInput {
	readonly chats: readonly INeedsYouChat[];
	readonly approvals: readonly INeedsYouApproval[];
	readonly questions: readonly INeedsYouQuestionRequest[];
	readonly now: number;
	/** How long a failed run stays listed. */
	readonly failedMs?: number;
}

/** A failed run older than this is history, not something waiting. */
export const NEEDS_YOU_FAILED_MS = 24 * 3_600_000;
/** More choices than this do not fit a row: the chat shows them. */
export const NEEDS_YOU_MAX_OPTIONS = 4;
const DETAIL_MAX = 200;

/** One line of at most `max` characters. */
export function oneLine(text: string | undefined, max = DETAIL_MAX): string {
	const line = (text ?? '').replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}\u2026` : line;
}

/** The choices of a request one click can answer: one question, one choice, a few options. */
export function quickAnswer(request: INeedsYouQuestionRequest): { readonly questionId: string; readonly options: readonly INeedsYouOption[] } | undefined {
	if (request.questions.length !== 1) {
		return undefined;
	}
	const question = request.questions[0];
	if (question.multiple || !question.options.length || question.options.length > NEEDS_YOU_MAX_OPTIONS) {
		return undefined;
	}
	return { questionId: question.id, options: question.options.map(option => ({ id: option.id, label: oneLine(option.label, 40) })) };
}

/** `shell: npm install`, with the agent's reason when it gave one. */
export function approvalDetail(approval: INeedsYouApproval): string {
	const what = [approval.action, oneLine(approval.resource, 140)].filter(Boolean).join(': ');
	// A pending request's reason can be the id of the policy rule that asked (`preset:edit:*`): not words for a person.
	const reason = /^[\w-]+:[\w-]+:\S*$/.test(approval.reason?.trim() ?? '') ? '' : oneLine(approval.reason, 80);
	return oneLine(reason ? `${what} (${reason})` : what);
}

/** The question, or the first of several with how many follow. */
export function questionDetail(request: INeedsYouQuestionRequest): string {
	const first = oneLine(request.questions[0]?.prompt, 160);
	const more = request.questions.length - 1;
	return more > 0 ? `${first} (+${more} more)` : first;
}

/**
 * Every item waiting on the user. A request at hand gives an item that can be answered in place; a
 * chat only known to wait (its request lives elsewhere) and a chat whose last run failed give an
 * item that opens the chat. Longest wait first.
 */
export function buildNeedsYou(input: INeedsYouInput): INeedsYouItem[] {
	const chats = new Map(input.chats.map(chat => [chat.id, chat]));
	const failedMs = input.failedMs ?? NEEDS_YOU_FAILED_MS;
	const items: INeedsYouItem[] = [];
	const answered = new Map<string, Set<'approval' | 'question'>>();
	const mark = (chatId: string, kind: 'approval' | 'question') => {
		// The request's own chat and the chats above it: one request, one item.
		const seen = new Set<string>();
		for (let id: string | undefined = chatId; id && !seen.has(id); id = chats.get(id)?.parentId) {
			seen.add(id);
			const kinds = answered.get(id) ?? new Set();
			kinds.add(kind);
			answered.set(id, kinds);
		}
	};
	const sinceOf = (chat: INeedsYouChat | undefined, kind: 'approval' | 'question', requestId?: string): number | undefined => {
		const inputs = (chat?.inputs ?? []).filter(item => item.kind === kind);
		const exact = requestId ? inputs.find(item => item.id === requestId) : undefined;
		return exact?.at ?? (inputs.length ? Math.min(...inputs.map(item => item.at)) : undefined);
	};

	for (const approval of input.approvals) {
		const chat = chats.get(approval.chatId);
		if (chat?.archived) {
			continue;
		}
		mark(approval.chatId, 'approval');
		items.push({
			key: `approval:${approval.id}`,
			kind: 'approval',
			chatId: approval.chatId,
			title: chat?.title ?? '',
			project: chat?.project ?? '',
			detail: approvalDetail(approval),
			since: approval.createdAt || sinceOf(chat, 'approval', approval.id) || input.now,
			requestId: approval.id,
			...(approval.risk ? { risk: approval.risk } : {}),
		});
	}

	for (const request of input.questions) {
		const chat = chats.get(request.chatId);
		if (chat?.archived || !request.questions.length) {
			continue;
		}
		mark(request.chatId, 'question');
		const quick = quickAnswer(request);
		items.push({
			key: `question:${request.id}`,
			kind: 'question',
			chatId: request.chatId,
			title: chat?.title ?? '',
			project: chat?.project ?? '',
			detail: questionDetail(request),
			since: sinceOf(chat, 'question', request.id) ?? chat?.lastAt ?? input.now,
			requestId: request.id,
			...(quick ? { questionId: quick.questionId, options: quick.options } : {}),
		});
	}

	for (const chat of input.chats) {
		if (chat.archived) {
			continue;
		}
		// Known to wait, but its request is not at hand here: the chat answers it.
		const waiting = new Set<'approval' | 'question'>([...(chat.inputs ?? []).map(item => item.kind), ...(chat.attention ? [chat.attention] : [])]);
		for (const kind of waiting) {
			if (answered.get(chat.id)?.has(kind)) {
				continue;
			}
			items.push({
				key: `${kind}:chat:${chat.id}`,
				kind,
				chatId: chat.id,
				title: chat.title,
				project: chat.project,
				detail: '',
				since: sinceOf(chat, kind) ?? chat.lastAt ?? input.now,
			});
		}
		const failed = chat.state === 'failed' || chat.state === 'interrupted';
		if (failed && !waiting.size && !chat.subagent && !chat.dismissed && input.now - (chat.lastAt ?? 0) < failedMs) {
			items.push({
				key: `failed:${chat.id}`,
				kind: 'failed',
				chatId: chat.id,
				title: chat.title,
				project: chat.project,
				detail: oneLine(chat.error),
				since: chat.lastAt ?? input.now,
				...(chat.state === 'interrupted' ? { interrupted: true } : {}),
			});
		}
	}
	return sortNeedsYou(items);
}

/** Longest wait first; ties keep a stable order by key. */
export function sortNeedsYou(items: readonly INeedsYouItem[]): INeedsYouItem[] {
	return [...items].sort((a, b) => a.since - b.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** How long something has waited: `<1m`, `12m`, `3h 5m`, `2d`. */
export function waitText(since: number, now: number): string {
	const minutes = Math.floor(Math.max(0, now - since) / 60_000);
	if (minutes < 1) {
		return '<1m';
	}
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		const rest = minutes % 60;
		return rest ? `${hours}h ${rest}m` : `${hours}h`;
	}
	return `${Math.floor(hours / 24)}d`;
}
