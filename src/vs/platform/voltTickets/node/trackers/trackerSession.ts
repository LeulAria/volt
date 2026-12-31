/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ILogService } from '../../../log/common/log.js';
import { VOLT_TICKET_PROVIDER_LABELS, VoltTicketError, VoltTicketProvider } from '../../common/voltTickets.js';
import { IVoltTrackerAccount } from '../../common/voltTrackers.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession, list, record, text } from './trackerAdapter.js';

export type TrackerFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What a tracker's last answer said about its request budget. */
export interface ITrackerRateLimitInfo {
	readonly remaining: number;
	readonly limit?: number;
	/** When the window resets (ms). */
	readonly resetAt?: number;
}

export interface ITrackerSessionOptions {
	readonly connectionId: string;
	readonly provider: VoltTicketProvider;
	readonly host: string;
	readonly apiBase: string;
	/** The account the connection was made with, read each time it is asked for. */
	readonly account?: () => IVoltTrackerAccount | undefined;
	/** The credential's headers. Called for every attempt, so an OAuth token can be renewed in between. */
	readonly authorize: () => Promise<Record<string, string>>;
	readonly logService: ILogService;
	readonly fetch?: TrackerFetch;
	readonly onRateLimit?: (info: ITrackerRateLimitInfo) => void;
	/** The tracker refused the credential (401). */
	readonly onAuthFailure?: () => void;
	readonly now?: () => number;
	readonly sleep?: (ms: number) => Promise<void>;
	/** 0 to 1, for the jitter of a retry's wait. */
	readonly random?: () => number;
}

export const TRACKER_HTTP_TIMEOUT_MS = 20_000;
export const TRACKER_CACHE_ENTRIES = 200;
/** The longest a request waits in line for a rate limit to lift before it gives up. */
export const TRACKER_MAX_INLINE_WAIT_MS = 30_000;
const GET_RETRIES = 2;
const RATE_LIMIT_RETRIES = 3;

interface ICacheEntry {
	readonly at: number;
	readonly etag?: string;
	readonly lastModified?: string;
	readonly response: ITrackerResponse;
}

/**
 * An authenticated line to one connection's tracker: see {@link ITrackerSession}. The credential
 * comes from `authorize` as headers and goes nowhere else: never into a URL, a log line or an
 * error's message.
 */
export function createTrackerSession(options: ITrackerSessionOptions): ITrackerSession {
	const label = VOLT_TICKET_PROVIDER_LABELS[options.provider];
	const fetchImpl: TrackerFetch = options.fetch ?? ((url, init) => fetch(url, init));
	const now = options.now ?? (() => Date.now());
	const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
	const random = options.random ?? Math.random;
	const cache = new Map<string, ICacheEntry>();
	const inFlight = new Map<string, Promise<ITrackerResponse>>();
	/** Bumped by every write: an answer that was asked for before it is not kept. */
	let generation = 0;

	const remember = (key: string, entry: ICacheEntry): void => {
		cache.delete(key);
		cache.set(key, entry);
		while (cache.size > TRACKER_CACHE_ENTRIES) {
			cache.delete(cache.keys().next().value!);
		}
	};

	const backoff = (attempt: number): number => Math.round(500 * 2 ** attempt * (0.75 + random() * 0.5));

	const resolveUrl = (request: ITrackerRequest): string => {
		const base = /^https?:\/\//i.test(request.url)
			? request.url
			: `${options.apiBase.replace(/\/+$/, '')}${request.url ? `/${request.url.replace(/^\/+/, '')}` : ''}`;
		const pairs: string[] = [];
		for (const [key, value] of Object.entries(request.query ?? {})) {
			if (value !== undefined) {
				pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
			}
		}
		return pairs.length ? `${base}${base.includes('?') ? '&' : '?'}${pairs.join('&')}` : base;
	};

	/** The URL as a log line may show it: no query (search text, cursors), never a credential. */
	const forLog = (url: string): string => url.replace(/[?#].*$/, '');

	const send = async (request: ITrackerRequest, readOnly: boolean): Promise<ITrackerResponse> => {
		const method = request.method ?? 'GET';
		const url = resolveUrl(request);
		const isGet = method === 'GET';
		const key = `${method} ${url}${request.headers ? ` ${JSON.stringify(request.headers)}` : ''}`;
		const cached = isGet ? cache.get(key) : undefined;
		if (cached && request.maxAgeMs && now() - cached.at <= request.maxAgeMs) {
			remember(key, cached);
			return cached.response;
		}
		const startedIn = generation;
		let failures = 0;
		let limited = 0;
		for (; ;) {
			const credential = await options.authorize();
			const headers: Record<string, string> = {
				'Accept': 'application/json',
				'User-Agent': 'Volt',
				...credential,
				...request.headers,
				...(request.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
				...(cached?.etag ? { 'If-None-Match': cached.etag } : cached?.lastModified ? { 'If-Modified-Since': cached.lastModified } : {}),
			};
			let response: Response;
			try {
				response = await fetchImpl(url, {
					method,
					headers,
					...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
					signal: AbortSignal.timeout(TRACKER_HTTP_TIMEOUT_MS),
				});
			} catch (err) {
				if (isGet && failures < GET_RETRIES) {
					await sleep(backoff(failures++));
					continue;
				}
				options.logService.warn(`[volt-tickets] ${label} could not be reached (${method} ${forLog(url)}): ${err instanceof Error ? err.name : 'error'}`);
				throw new VoltTicketError('network', `${label} could not be reached. Check the connection and try again.`);
			}
			const responseHeaders: Record<string, string> = {};
			response.headers.forEach((value, name) => { responseHeaders[name.toLowerCase()] = value; });
			const rate = readRateLimit(options.provider, responseHeaders, now());
			if (rate.info) {
				options.onRateLimit?.(rate.info);
			}

			if (response.status === 304 && cached) {
				const fresh: ICacheEntry = { ...cached, at: now() };
				if (startedIn === generation) {
					remember(key, fresh);
				}
				return cached.response;
			}

			if (response.ok) {
				const body = response.status === 204 || response.status === 205 ? '' : await response.text().catch(() => '');
				let data: unknown;
				if (body.trim()) {
					try {
						data = JSON.parse(body);
					} catch {
						throw new VoltTicketError('failed', `${label} sent an answer Volt could not read.`);
					}
				}
				const answer: ITrackerResponse = { status: response.status, data, headers: responseHeaders };
				if (isGet) {
					const etag = responseHeaders['etag'];
					const lastModified = responseHeaders['last-modified'];
					if (startedIn === generation && (etag || lastModified || request.maxAgeMs)) {
						remember(key, { at: now(), response: answer, ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) });
					}
				} else if (!readOnly) {
					// A write changes what the cached answers describe.
					generation++;
					cache.clear();
				}
				return answer;
			}

			const detail = scrub((await response.text().catch(() => '')).slice(0, 2000), credential);
			const graphqlCode = text(record(record(list(record(parseJson(detail)).errors)[0]).extensions).code);
			const isLimited = response.status === 429 || graphqlCode === 'RATELIMITED'
				|| (response.status === 403 && (responseHeaders['x-ratelimit-remaining'] === '0' || responseHeaders['retry-after'] !== undefined));
			if (isLimited) {
				const wait = rate.retryAfterMs ?? (rate.info?.resetAt !== undefined && rate.info.remaining === 0 ? Math.max(0, rate.info.resetAt - now()) : undefined) ?? backoff(limited + 1);
				if (wait > TRACKER_MAX_INLINE_WAIT_MS || limited >= RATE_LIMIT_RETRIES) {
					options.logService.warn(`[volt-tickets] ${label} is rate limiting (${method} ${forLog(url)}, ${response.status})`);
					throw new VoltTicketError('rateLimit', `${label} is rate limiting requests. ${resetSentence(wait, now())}`);
				}
				limited++;
				// A little past the moment the tracker named, so the retry does not land on the edge.
				await sleep(wait + Math.round(random() * 250));
				continue;
			}
			if (isGet && (response.status === 502 || response.status === 503 || response.status === 504) && failures < GET_RETRIES) {
				await sleep(backoff(failures++));
				continue;
			}

			options.logService.warn(`[volt-tickets] ${label} answered ${response.status} (${method} ${forLog(url)})`);
			if (response.status === 401) {
				options.onAuthFailure?.();
				throw new VoltTicketError('auth', `${label} refused the credentials. Connect it again in Volt Settings > Integrations.`);
			}
			if (response.status === 403) {
				// GitHub answers 403 or 404 for a private repository the account cannot see.
				throw options.provider === 'github'
					? new VoltTicketError('notFound', `${label} has nothing there, or the connected account cannot see it.`)
					: new VoltTicketError('auth', `${label} does not let the connected account do that. Check the token's permissions in Volt Settings > Integrations.`);
			}
			if (response.status === 404) {
				throw new VoltTicketError('notFound', `${label} has nothing there, or the connected account cannot see it.`);
			}
			const said = trackerSaid(detail);
			throw new VoltTicketError('failed', `${label} answered ${response.status}${said ? `: ${said}` : '.'}`);
		}
	};

	const shared = (key: string | undefined, work: () => Promise<ITrackerResponse>): Promise<ITrackerResponse> => {
		if (!key) {
			return work();
		}
		const running = inFlight.get(key);
		if (running) {
			return running;
		}
		const started = work().finally(() => inFlight.delete(key));
		inFlight.set(key, started);
		return started;
	};

	return {
		connectionId: options.connectionId,
		host: options.host,
		apiBase: options.apiBase,
		get account() { return options.account?.(); },
		request<T>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
			const method = request.method ?? 'GET';
			const key = method === 'GET' ? `GET ${resolveUrl(request)} ${JSON.stringify(request.headers ?? {})} ${request.maxAgeMs ?? 0}` : undefined;
			return shared(key, () => send(request, false)) as Promise<ITrackerResponse<T>>;
		},
		async graphql<T>(query: string, variables?: Readonly<Record<string, unknown>>, url?: string): Promise<T> {
			const body = { query, variables: variables ?? {} };
			// A query reads: identical ones in flight share a request, and it leaves the cache alone.
			const readOnly = !/^\s*mutation\b/.test(query);
			const target = url ?? options.apiBase;
			const answer = await shared(readOnly ? `GRAPHQL ${target} ${JSON.stringify(body)}` : undefined, () => send({ method: 'POST', url: target, body }, readOnly));
			const result = record(answer.data);
			const problem = record(list(result.errors)[0]);
			if ((result.data === undefined || result.data === null) && result.errors !== undefined) {
				const message = text(problem.message) || 'the request failed';
				const code = text(record(problem.extensions).code) || text(problem.type);
				if (code === 'RATELIMITED' || code === 'RATE_LIMITED') {
					throw new VoltTicketError('rateLimit', `${label} is rate limiting requests. Try again in a few minutes.`);
				}
				if (/not found/i.test(message) || code === 'NOT_FOUND') {
					throw new VoltTicketError('notFound', `${label} has nothing there, or the connected account cannot see it.`);
				}
				if (/auth|forbidden/i.test(code) || /authentication|not authenticated/i.test(message)) {
					if (!/forbidden/i.test(code)) {
						options.onAuthFailure?.();
					}
					throw new VoltTicketError('auth', `${label} refused the credentials. Connect it again in Volt Settings > Integrations.`);
				}
				throw new VoltTicketError('failed', `${label}: ${message.slice(0, 300)}`);
			}
			return (result.data ?? {}) as T;
		},
	};
}

function parseJson(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

/** Takes the credential's own values out of a tracker's error text, should it echo them. */
function scrub(value: string, credential: Record<string, string>): string {
	let out = value;
	for (const header of Object.values(credential)) {
		for (const part of [header, ...header.split(/[\s"=,]+/)]) {
			if (part.length >= 8) {
				out = out.split(part).join('***');
			}
		}
	}
	return out;
}

/** The tracker's own sentence about a failure, when its answer carries one. */
function trackerSaid(detail: string): string {
	const json = record(parseJson(detail));
	const first = record(list(json.errors)[0]);
	const said = text(json.message) || text(list(json.errorMessages)[0]) || text(first.message) || text(list(json.message)[0])
		|| (typeof json.error === 'string' ? text(json.error_description) || json.error : '')
		|| Object.values(record(json.errors)).map(text).find(Boolean) || '';
	const line = said.replace(/\s+/g, ' ').trim().slice(0, 300);
	return line && !/[.!?]$/.test(line) ? `${line}.` : line;
}

function resetSentence(waitMs: number, now: number): string {
	const minutes = Math.max(1, Math.ceil(waitMs / 60_000));
	const at = new Date(now + waitMs);
	const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
	return waitMs < 60_000
		? 'It lifts in under a minute: try again then.'
		: `It resets in about ${minutes} minute${minutes === 1 ? '' : 's'} (at ${clock}).`;
}

/** A reset or retry header's moment in ms: seconds or milliseconds since the epoch, or a date. */
function moment(value: string | undefined): number | undefined {
	if (!value) {
		return undefined;
	}
	const number = Number(value);
	if (Number.isFinite(number)) {
		return number > 1e11 ? number : number * 1000;
	}
	const date = Date.parse(value);
	return Number.isFinite(date) ? date : undefined;
}

function count(value: string | undefined): number | undefined {
	const number = value === undefined || value === '' ? NaN : Number(value);
	return Number.isFinite(number) ? number : undefined;
}

/**
 * Each tracker's rate limit headers. GitHub: `x-ratelimit-*`, reset in epoch seconds. GitLab:
 * `ratelimit-*`. Linear: `x-ratelimit-requests-*`, reset in epoch milliseconds. Jira:
 * `x-ratelimit-remaining` and `retry-after`. Sentry: `x-sentry-rate-limit-*`, reset in epoch seconds. ClickUp:
 * `x-ratelimit-*`. Trello, Asana and Shortcut send none: a 429 (with `retry-after` on Asana) is all they say.
 */
export function readRateLimit(provider: VoltTicketProvider, headers: Readonly<Record<string, string>>, now: number): { readonly info?: ITrackerRateLimitInfo; readonly retryAfterMs?: number } {
	const prefix = provider === 'gitlab' ? 'ratelimit' : provider === 'linear' ? 'x-ratelimit-requests' : provider === 'sentry' ? 'x-sentry-rate-limit' : 'x-ratelimit';
	const remaining = provider === 'trello' ? undefined : count(headers[`${prefix}-remaining`]);
	const limit = count(headers[`${prefix}-limit`]);
	const resetAt = moment(headers[`${prefix}-reset`]);
	const retry = headers['retry-after'];
	const seconds = count(retry);
	const retryDate = seconds === undefined && retry ? Date.parse(retry) : NaN;
	const retryAfterMs = seconds !== undefined ? Math.max(0, seconds * 1000) : Number.isFinite(retryDate) ? Math.max(0, retryDate - now) : undefined;
	const reset = resetAt ?? (retryAfterMs !== undefined ? now + retryAfterMs : undefined);
	return {
		...(remaining !== undefined ? { info: { remaining, ...(limit !== undefined ? { limit } : {}), ...(reset !== undefined ? { resetAt: reset } : {}) } } : {}),
		...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
	};
}
