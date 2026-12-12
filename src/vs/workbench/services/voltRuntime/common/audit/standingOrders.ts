/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Standing orders: what a user asked to have done again and again or later ("send hello to that
 * chat every 10 minutes", "check the deploy every hour and tell me"). They are automations
 * (`automations.ts`); this module holds the rules around them that need no service: hearing such
 * a request in a prompt, the rows a chat shows for the orders that run in it or were given in it,
 * and naming the chat an order delivers into.
 */

import { AutomationRunStatus, describeSchedule, describeTrigger, IAutomation, IAutomationTrigger, nextRunOf } from '../automations/automations.js';

//#region Hearing the request

/** "how do I run it every time before commit": a question about doing it, not an order. */
const HOW_TO = /^\s*(?:how|what|why|which|where|when|is there|are there|does|did|should i|explain|describe)\b/i;

const UNIT = '(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|mornings?|afternoons?|evenings?|nights?|weekdays?|weekends?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
/** "every 10 minutes", "every other day", "every morning", "each hour", "once a day", "twice an hour". */
const INTERVAL = new RegExp(`\\b(?:every|each) (?:(?:\\d+|a few|few|couple of|other|single|half(?: an)?|one|two|three|four|five|six|ten|fifteen|twenty|thirty)\\s+)?${UNIT}(?![\\w-])|\\b(?:once|twice|\\d+ times) (?:a|an|per|every) (?:minute|hour|day|week|month)\\b`, 'i');
/** "daily at 9", "weekdays at 18:30", "hourly" after a verb for the agent ("check it hourly"). */
const CLOCKED = /\b(?:daily|nightly|weekly|hourly|weekdays|weekends) (?:at|on|around) |\b(?:check|run|send|post|ping|report|remind|tell|message|poll|sync|fetch)\b[^.?!\n]{0,60}\b(?:hourly|daily|nightly|weekly)\b|\bon a schedule\b|\bschedule (?:a|an|this|it|that|the)\b[^.?!\n]{0,40}\b(?:to run|for|at|every)\b/i;
/** "keep checking", "keep an eye on", "until I say stop". */
const KEEP_GOING = /\bkeep (?:on )?(?:checking|watching|monitoring|polling|pinging|sending|an eye on)\b|\buntil i (?:say|tell you)(?: to)? (?:stop|so|otherwise)\b|\buntil i (?:stop|cancel) (?:you|it|this)\b|\buntil (?:told|i say) (?:otherwise|stop)\b/i;
/** "remind me in 20 minutes", "remind me at 5", "remind me tomorrow"; not "remind me what this does". */
const REMIND = /\bremind (?:me|us)\b[^.?!\n]{0,80}?\b(?:in (?:\d+|a|an|half|one|two|five|ten)\b|at \d|tomorrow|tonight|later today|every|each|on (?:mon|tue|wed|thu|fri|sat|sun)|next (?:week|month|hour|morning))/i;
/** "whenever the build fails", "every time a PR opens"; not "whenever you can". */
const CONDITION = /\bwhenever (?!you(?:'re| are| want| can| like| get| have| feel)\b|i want\b|possible\b|convenient\b|needed\b|necessary\b)|\bevery ?time\b|\beach time\b/i;
/** A condition is an order only with something for the agent to do about it then. */
const REACTION = /\b(?:(?:tell|notify|ping|remind|alert|message|email|text|update|warn) (?:me|us|them|him|her|the team)|let (?:me|us) know|send (?:me|us|a|an|the|it|that|this)\b|post (?:a|an|the|it|to|in)\b|report (?:back|to|it)\b|re-?run\b|restart\b|redeploy\b|retry\b)/i;

/**
 * The prompt asks for something done repeatedly, later, or each time something happens: an order
 * that outlives the turn. "every file" or "every test" is not one, nor is a how-to question, nor
 * a report of what happens each time ("it crashes every time I open it").
 */
export function wantsStandingOrder(text: string): boolean {
	if (!text || HOW_TO.test(text)) {
		return false;
	}
	return INTERVAL.test(text) || CLOCKED.test(text) || KEEP_GOING.test(text) || REMIND.test(text) || (CONDITION.test(text) && REACTION.test(text));
}

//#endregion

//#region Rows

export interface IStandingOrderRun {
	readonly status: AutomationRunStatus;
	readonly at: number;
	readonly threadId?: string;
	readonly turnId?: string;
	readonly error?: string;
}

export interface IStandingOrderRow {
	readonly id: string;
	readonly name: string;
	/** "every 10 min", "every day at 09:00", "weekdays at 18:30". */
	readonly schedule: string;
	/** Undefined when paused, or when it only runs on events. */
	readonly nextRunAt?: number;
	readonly enabled: boolean;
	/** Where its runs go: this chat, another chat, or a new chat each time. */
	readonly target: 'here' | 'elsewhere' | 'new';
	readonly targetTitle?: string;
	readonly runCount: number;
	readonly lastRun?: { readonly status: AutomationRunStatus; readonly at: number; readonly error?: string };
	/** The last five runs, newest first. */
	readonly recent: readonly IStandingOrderRun[];
}

/** Runs kept on a row. */
export const STANDING_ORDER_RECENT_RUNS = 5;

/** "every 10 min", "every 2 hr", "every day at 09:00", "on pull request opened"; "no schedule" without triggers. */
export function shortSchedule(triggers: readonly IAutomationTrigger[], now = Date.now()): string {
	const ordered = [...triggers.filter(trigger => trigger.provider === 'schedule' && trigger.schedule), ...triggers.filter(trigger => trigger.provider !== 'schedule' || !trigger.schedule)];
	const first = ordered[0];
	if (!first) {
		return 'no schedule';
	}
	let text: string;
	if (first.provider === 'schedule' && first.schedule) {
		if (first.schedule.type === 'interval') {
			const minutes = Math.max(1, Math.round(first.schedule.everyMs / 60_000));
			text = minutes % 1440 === 0 ? (minutes === 1440 ? 'every day' : `every ${minutes / 1440} days`)
				: minutes % 60 === 0 ? (minutes === 60 ? 'every hour' : `every ${minutes / 60} hr`)
					: minutes === 1 ? 'every minute' : `every ${minutes} min`;
		} else {
			const described = describeSchedule(first.schedule, first.timezone, now);
			text = described.charAt(0).toLowerCase() + described.slice(1);
		}
	} else {
		const described = describeTrigger(first, now);
		text = `on ${described.charAt(0).toLowerCase()}${described.slice(1)}`;
	}
	return ordered.length > 1 ? `${text} +${ordered.length - 1}` : text;
}

/**
 * The orders a chat shows: automations whose runs go into it, and those an agent made from it.
 * Active ones first, by their next run; paused ones after, by name.
 */
export function standingOrderRows(automations: readonly IAutomation[], chatId: string | undefined, now: number, titleOf?: (chatId: string) => string | undefined): IStandingOrderRow[] {
	if (!chatId) {
		return [];
	}
	const rows = automations.filter(automation => automation.threadId === chatId || automation.sourceThreadId === chatId).map((automation): IStandingOrderRow => {
		const runs = automation.runs.filter(run => run.status !== 'skipped');
		const last = runs.at(-1);
		const nextRunAt = nextRunOf(automation);
		const target = !automation.threadId ? 'new' : automation.threadId === chatId ? 'here' : 'elsewhere';
		const targetTitle = target === 'elsewhere' ? titleOf?.(automation.threadId!) : undefined;
		return {
			id: automation.id,
			name: automation.name,
			schedule: shortSchedule(automation.triggers, now),
			...(nextRunAt !== undefined ? { nextRunAt } : {}),
			enabled: automation.enabled,
			target,
			...(targetTitle ? { targetTitle } : {}),
			runCount: automation.runCount,
			...(last ? { lastRun: { status: last.status, at: last.finishedAt ?? last.at, ...(last.error ? { error: last.error } : {}) } } : {}),
			recent: runs.slice(-STANDING_ORDER_RECENT_RUNS).reverse().map(run => ({
				status: run.status,
				at: run.at,
				...(run.threadId ? { threadId: run.threadId } : {}),
				...(run.turnId ? { turnId: run.turnId } : {}),
				...(run.error ? { error: run.error } : {}),
			})),
		};
	});
	return rows.sort((a, b) => {
		if (a.enabled !== b.enabled) {
			return a.enabled ? -1 : 1;
		}
		const [nextA, nextB] = [a.nextRunAt ?? Number.POSITIVE_INFINITY, b.nextRunAt ?? Number.POSITIVE_INFINITY];
		return nextA !== nextB ? nextA - nextB : a.name.localeCompare(b.name);
	});
}

/** "40s", "4m", "3h", "2d": a span short enough for a row. */
export function shortSpan(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** "next in 4m"; "due now" for a run whose time has come. */
export function nextRunText(at: number, now: number): string {
	return at <= now ? 'due now' : `next in ${shortSpan(at - now)}`;
}

/** "3m ago"; "just now" under ten seconds. */
export function agoText(at: number, now: number): string {
	return now - at < 10_000 ? 'just now' : `${shortSpan(now - at)} ago`;
}

//#endregion

//#region Naming a chat

export interface IChatName {
	readonly id: string;
	readonly title: string;
}

export type ChatMatch =
	| { readonly id: string; readonly title: string }
	| { readonly error: string };

const CLOSE_MATCHES_SHOWN = 5;

function chatLine(chat: IChatName): string {
	return `"${chat.title}" (${chat.id})`;
}

/**
 * The chat an agent named by id or by its exact title (case and outer spaces aside). A title two
 * chats share, or one no chat has, is an error that lists the chats it could mean.
 */
export function matchChat(query: string, chats: readonly IChatName[]): ChatMatch {
	const wanted = query.trim();
	const byId = chats.find(chat => chat.id === wanted);
	if (byId) {
		return { id: byId.id, title: byId.title };
	}
	const lower = wanted.toLowerCase();
	const exact = chats.filter(chat => chat.title.trim().toLowerCase() === lower);
	if (exact.length === 1) {
		return { id: exact[0].id, title: exact[0].title };
	}
	if (exact.length > 1) {
		return { error: `${exact.length} chats are titled "${wanted}": ${exact.slice(0, CLOSE_MATCHES_SHOWN).map(chatLine).join(', ')}${exact.length > CLOSE_MATCHES_SHOWN ? ` and ${exact.length - CLOSE_MATCHES_SHOWN} more` : ''}. Pass the id of the one meant.` };
	}
	const words = lower.split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2);
	const scored = chats.map(chat => {
		const title = chat.title.toLowerCase();
		const score = (lower && title.includes(lower) ? 10 : 0) + words.filter(word => title.includes(word)).length;
		return { chat, score };
	}).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, CLOSE_MATCHES_SHOWN);
	return { error: `No chat has the id or exact title "${wanted}".${scored.length ? ` Close: ${scored.map(entry => chatLine(entry.chat)).join(', ')}.` : ''} Pass a chat id, an exact title, or "this" for this chat.` };
}

//#endregion
