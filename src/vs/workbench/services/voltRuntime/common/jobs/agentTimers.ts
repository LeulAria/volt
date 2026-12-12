/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';

/**
 * Timers: an agent's `setTimeout` and `setInterval`. The agent tells Volt when to call it back
 * ("in 5 minutes", "every hour", "after 5, then 25, then 10 minutes"), with a note to itself and,
 * if it wants, a command Volt runs first. Volt keeps the time while the agent is idle, shows the
 * countdown in the chat and the side toolbar, and when the timer fires sends the note (and what the
 * command printed) back to the chat as a message the agent acts on. Pure rules here; the window's
 * service keeps the clocks and draws the rows.
 *
 * A timer lives with its chat in this window. Work that must run with Volt closed, or on a
 * calendar ("weekdays at 9"), is an automation.
 */
export const TIMER_SET_TOOL_NAME = 'timer_set';
export const TIMER_LIST_TOOL_NAME = 'timer_list';
export const TIMER_CANCEL_TOOL_NAME = 'timer_cancel';

export const TIMER_TOOL_NAMES = [TIMER_SET_TOOL_NAME, TIMER_LIST_TOOL_NAME, TIMER_CANCEL_TOOL_NAME] as const;

/** The shortest wait before a fire, and between two fires of a repeating timer. */
export const MIN_TIMER_DELAY_MS = 5_000;
export const MIN_TIMER_EVERY_MS = 30_000;
/** The longest single wait, and how long a repeating timer lives. */
export const MAX_TIMER_DELAY_MS = 7 * 24 * 60 * 60_000;
export const MAX_TIMER_LIFE_MS = 7 * 24 * 60 * 60_000;
/** Fires a timer may have in all. */
export const MAX_TIMER_FIRES = 500;
/** A timer's command that takes longer than this is stopped. */
export const TIMER_COMMAND_TIMEOUT_MS = 10 * 60_000;
const WAKE_OUTPUT_CHARS = 2_000;
const WAKE_OUTPUT_LINES = 30;

export const TIMER_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: TIMER_SET_TOOL_NAME,
		title: 'Setting timer',
		group: 'terminal',
		description: [
			'Ask Volt to call you back later in this chat: your setTimeout and setInterval. Use it when the user says "in 5 minutes", "after an hour", "every 10 minutes", "ping me hourly", "check again later", or gives a list of waits ("5 minutes, then 25, then 10").',
			'Volt keeps the time while you are idle, shows the user a live countdown under your reply and in the side toolbar, and when the timer fires sends you `message` (your note to yourself: what to do then) as a new message in this chat, which you act on.',
			'`after` is one wait; `every` repeats; `delays` is a list of waits, each counted from the fire before it. With `command`, Volt runs that shell command at each fire and includes what it printed, so you need not re-run it. `wake: false` only runs the command and shows the user its result, without a turn of yours.',
			'Call it and end your turn: never sleep, poll or loop to pass time. For a job you already started and want to hear the end of, use watch_job; for work on a calendar or with Volt closed, an automation.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				title: { type: 'string', description: 'Two to four words for the user, e.g. "Check deploy", "Hourly ping", "Re-run tests".' },
				message: { type: 'string', description: 'What you should do when it fires, written to yourself, e.g. "Check the deploy with `terraform show` and tell the user whether it finished."' },
				after: { type: 'string', description: 'Wait before the first fire: "5m", "90s", "1h30m", "2 hours". Alone: fires once.' },
				every: { type: 'string', description: 'Repeat this often after the first fire: "10m", "1h". Without `after`, the first fire is one `every` from now. At least 30s.' },
				delays: { type: 'array', items: { type: 'string' }, description: 'Waits in order, each from the fire before it: ["5m", "25m", "10m"] fires at 5, 30 and 40 minutes. Ends after the last, unless `every` continues it.' },
				times: { type: 'integer', description: 'With `every`: how many fires in all, then it ends. Default: until cancelled (7 days at most).' },
				command: { type: 'string', description: 'Optional shell command Volt runs in the project at each fire (e.g. `npm test`, `curl -s https://host/health`); its output is given to you with the message.' },
				cwd: { type: 'string', description: 'Folder `command` runs in, relative to the project or absolute.' },
				wake: { type: 'boolean', description: 'Send you the message when it fires (default true). False with `command`: Volt only runs it and shows the user the result.' },
			},
			required: ['title'],
		},
	},
	{
		name: TIMER_LIST_TOOL_NAME,
		title: 'Listing timers',
		group: 'terminal',
		description: 'This chat\'s timers: id, what each is for, when it fires next and how many times it has fired.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: TIMER_CANCEL_TOOL_NAME,
		title: 'Cancelled timer',
		group: 'terminal',
		description: 'Cancel a timer of this chat so it never fires again. Without `id`, every timer of this chat.',
		inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Timer id from timer_set (e.g. "timer-3fa2c1").' } } },
	},
];

export function isTimerToolName(name: string): boolean {
	return (TIMER_TOOL_NAMES as readonly string[]).includes(name);
}

/** A timer as the agent asked for it, checked and normalized. */
export interface IAgentTimerSpec {
	readonly title: string;
	/** The agent's note to itself, sent back at each fire. */
	readonly message: string | undefined;
	/** Waits in order, each from the fire before it (the first from when it was set). */
	readonly delays: readonly number[];
	/** After `delays`: this wait, again and again. */
	readonly everyMs: number | undefined;
	/** Fires in all; undefined for a repeating timer that runs until cancelled. */
	readonly maxFires: number | undefined;
	readonly command: string | undefined;
	readonly cwd: string | undefined;
	readonly wake: boolean;
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function clip(value: string, max: number): string {
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** A title fit for a row and for the wake message's quotes. */
export function timerTitle(value: string): string {
	return clip(value.replace(/\s+/g, ' ').replace(/"/g, '\'').trim(), 60);
}

const UNIT_MS: readonly (readonly [RegExp, number])[] = [
	[/^(ms|msecs?|milliseconds?)$/, 1],
	[/^(s|secs?|seconds?)$/, 1000],
	[/^(m|mins?|minutes?)$/, 60_000],
	[/^(h|hrs?|hours?)$/, 3_600_000],
	[/^(d|days?)$/, 86_400_000],
];

/**
 * "5m", "90s", "1h30m", "1.5 hours", "2 hours 5 minutes", "every 10 min", "in 5 minutes" and bare
 * numbers (seconds) → milliseconds. Undefined when any part of it is not a duration.
 */
export function parseTimerDuration(value: unknown): number | undefined {
	if (typeof value === 'number') {
		return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : undefined;
	}
	if (typeof value !== 'string') {
		return undefined;
	}
	const source = value.trim().toLowerCase().replace(/^(every|in|after)\s+/, '').replace(/\band\b|,/g, ' ').trim();
	if (!source) {
		return undefined;
	}
	const part = /(\d+(?:\.\d+)?)\s*([a-z]+)?\s*/y;
	let total = 0;
	let at = 0;
	while (at < source.length) {
		part.lastIndex = at;
		const match = part.exec(source);
		if (!match) {
			return undefined;
		}
		const unit = match[2];
		const factor = unit === undefined ? 1000 : UNIT_MS.find(([pattern]) => pattern.test(unit))?.[1];
		if (factor === undefined) {
			return undefined;
		}
		total += Number(match[1]) * factor;
		at = part.lastIndex;
	}
	return total > 0 ? Math.round(total) : undefined;
}

export function parseTimerArgs(args: Record<string, unknown>): IAgentTimerSpec | { readonly error: string } {
	const title = text(args.title) ?? text(args.name);
	if (!title) {
		return { error: 'Give `title`: two to four words for the user.' };
	}
	const command = text(args.command);
	const message = text(args.message) ?? text(args.prompt) ?? text(args.note);
	const wake = args.wake !== false;
	if (!wake && !command) {
		return { error: '`wake: false` needs a `command` for Volt to run; without either the timer would do nothing.' };
	}
	if (wake && !message && !command) {
		return { error: 'Give `message` (what you should do when it fires), a `command` for Volt to run, or both.' };
	}
	const duration = (value: unknown, name: string, min: number): number | { readonly error: string } => {
		const ms = parseTimerDuration(value);
		if (ms === undefined) {
			return { error: `${name} is not a duration Volt can read. Write it like "5m", "90s", "1h30m" or "2 hours".` };
		}
		if (ms < min) {
			return { error: `${name} is too short: at least ${formatTimerSpan(min)}.` };
		}
		if (ms > MAX_TIMER_DELAY_MS) {
			return { error: `${name} is too long: at most ${formatTimerSpan(MAX_TIMER_DELAY_MS)}. For later than that, make an automation.` };
		}
		return ms;
	};
	const delays: number[] = [];
	const rawDelays = Array.isArray(args.delays) ? args.delays : args.delays !== undefined && args.delays !== null ? [args.delays] : [];
	if (args.after !== undefined && args.after !== null) {
		const after = duration(args.after, '`after`', MIN_TIMER_DELAY_MS);
		if (typeof after !== 'number') {
			return after;
		}
		delays.push(after);
	}
	for (const [index, raw] of rawDelays.entries()) {
		const delay = duration(raw, `\`delays\` item ${index + 1}`, MIN_TIMER_DELAY_MS);
		if (typeof delay !== 'number') {
			return delay;
		}
		delays.push(delay);
	}
	let everyMs: number | undefined;
	if (args.every !== undefined && args.every !== null) {
		const every = duration(args.every, '`every`', MIN_TIMER_EVERY_MS);
		if (typeof every !== 'number') {
			return every;
		}
		everyMs = every;
	}
	if (!delays.length && everyMs === undefined) {
		return { error: 'Say when: `after` (one wait), `every` (repeating), or `delays` (a list of waits).' };
	}
	if (delays.length > MAX_TIMER_FIRES) {
		return { error: `At most ${MAX_TIMER_FIRES} waits.` };
	}
	let maxFires: number | undefined;
	if (everyMs === undefined) {
		maxFires = delays.length;
	} else if (args.times !== undefined && args.times !== null) {
		const times = typeof args.times === 'string' ? Number(args.times.trim()) : args.times;
		if (typeof times !== 'number' || !Number.isInteger(times) || times < 1) {
			return { error: '`times` must be a whole number of 1 or more.' };
		}
		maxFires = Math.min(Math.max(times, delays.length), MAX_TIMER_FIRES);
	}
	return { title: timerTitle(title), message, delays, everyMs, maxFires, command, cwd: text(args.cwd), wake };
}

/** The wait before fire number `fired + 1`; undefined when the timer has had its last fire. */
export function nextTimerDelay(spec: Pick<IAgentTimerSpec, 'delays' | 'everyMs' | 'maxFires'>, fired: number): number | undefined {
	if (fired >= (spec.maxFires ?? MAX_TIMER_FIRES)) {
		return undefined;
	}
	return fired < spec.delays.length ? spec.delays[fired] : spec.everyMs;
}

/** "45s", "5m", "1h 30m", "2d 3h": a wait as people say it. */
export function formatTimerSpan(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	if (total < 60) {
		return `${total}s`;
	}
	const days = Math.floor(total / 86_400);
	const hours = Math.floor((total % 86_400) / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	if (days) {
		return hours ? `${days}d ${hours}h` : `${days}d`;
	}
	if (hours) {
		return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
	}
	return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** A countdown as a clock: "0:42", "4:32", "1:02:03", "2d 3h" past a day. */
export function formatTimerCountdown(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	if (total >= 86_400) {
		return formatTimerSpan(total * 1000);
	}
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = String(total % 60).padStart(2, '0');
	return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** "once, in 5m", "every 1h", "every 10m, 6 times", "after 5m, then 25m, then 10m": the schedule in a line. */
export function describeTimer(spec: Pick<IAgentTimerSpec, 'delays' | 'everyMs' | 'maxFires'>): string {
	const waits = spec.delays.map(formatTimerSpan);
	if (spec.everyMs === undefined) {
		return waits.length === 1 ? `once, in ${waits[0]}` : `after ${waits.join(', then ')}`;
	}
	const every = `every ${formatTimerSpan(spec.everyMs)}`;
	const times = spec.maxFires !== undefined ? `, ${spec.maxFires} times` : '';
	if (!waits.length) {
		return `${every}${times}`;
	}
	return `after ${waits.join(', then ')}, then ${every}${times}`;
}

/** "run 2 of 5", "run 7": which fire this is. */
export function timerRunLabel(fired: number, maxFires: number | undefined): string {
	return maxFires !== undefined && maxFires > 1 ? `run ${fired} of ${maxFires}` : maxFires === 1 ? 'fired' : `run ${fired}`;
}

export const TIMER_WAKE_PREFIX = '[Volt] Timer';

export interface ITimerWakeInput {
	readonly id: string;
	readonly spec: IAgentTimerSpec;
	/** Fires so far, this one included. */
	readonly fired: number;
	/** The wait before the next fire; undefined when this was the last. */
	readonly nextMs: number | undefined;
	/** What `command` did at this fire. */
	readonly run?: { readonly output: string; readonly exitCode: number | undefined; readonly timedOut?: boolean; readonly refused?: string };
	/** The timer ended because it reached its lifetime, not its last fire. */
	readonly expired?: boolean;
}

function outputTail(output: string): string | undefined {
	const lines = output.replace(/\r/g, '').split('\n').map(line => line.trimEnd()).filter(line => line.trim());
	if (!lines.length) {
		return undefined;
	}
	const tail = lines.slice(-WAKE_OUTPUT_LINES).join('\n');
	return tail.length > WAKE_OUTPUT_CHARS ? `…${tail.slice(-WAKE_OUTPUT_CHARS)}` : tail;
}

/** What a timer's command did, in a few words for its row. */
export function timerRunLine(run: NonNullable<ITimerWakeInput['run']>): string {
	if (run.refused) {
		return `Not run: ${run.refused}`;
	}
	if (run.timedOut) {
		return 'Stopped: took too long';
	}
	const last = run.output.replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean).pop();
	const status = run.exitCode === 0 ? 'ok' : `exit ${run.exitCode ?? '?'}`;
	return last ? `${status} · ${clip(last, 140)}` : status;
}

/** The message that calls the agent back, and the one line the chat shows for it. */
export function timerWakeMessage(input: ITimerWakeInput): { readonly text: string; readonly summary: string } {
	const { spec, fired } = input;
	const name = `"${timerTitle(spec.title)}"`;
	const run = timerRunLabel(fired, spec.maxFires);
	const parts: string[] = [`${TIMER_WAKE_PREFIX} ${name} fired (${run}, ${input.id}; set ${describeTimer(spec)}).`];
	if (spec.message) {
		parts.push(`You set it with this note to yourself: ${spec.message}`);
	}
	if (spec.command && input.run) {
		const result = input.run;
		if (result.refused) {
			parts.push(`Volt could not run \`${spec.command}\`: ${result.refused}.`);
		} else {
			const tail = outputTail(result.output);
			const how = result.timedOut ? 'did not finish in time and was stopped' : `exited ${result.exitCode ?? 'without a code'}`;
			parts.push(`Volt ran \`${spec.command}\` for you; it ${how}.${tail ? ` Its last lines:\n\`\`\`\n${tail}\n\`\`\`` : ' It printed nothing.'}`);
		}
	}
	if (input.nextMs !== undefined && !input.expired) {
		parts.push(`It fires again in ${formatTimerSpan(input.nextMs)}; call ${TIMER_CANCEL_TOOL_NAME} with id ${input.id} once it is no longer needed.`);
	} else {
		parts.push(input.expired ? `That was its last run: a timer lives ${formatTimerSpan(MAX_TIMER_LIFE_MS)} at most. Set it again if it is still needed.` : 'That was its last run.');
	}
	parts.push('Do what the note asks now and tell the user what you found.');
	return { text: parts.join('\n'), summary: `${spec.title} · ${run}` };
}
