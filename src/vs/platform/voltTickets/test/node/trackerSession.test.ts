/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { voltTicketErrorCode, VoltTicketProvider } from '../../common/voltTickets.js';
import { createTrackerSession, ITrackerRateLimitInfo, ITrackerSessionOptions, readRateLimit } from '../../node/trackers/trackerSession.js';

const TOKEN = 'ghp_SECRETsecretSECRETsecret1234';

interface ICall {
	readonly url: string;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body?: string;
}

type Answer = Response | Error | ((call: ICall) => Response | Promise<Response>);

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
	return new Response(status === 204 || status === 304 ? null : JSON.stringify(body), { status, headers });
}

function harness(answers: Answer[], overrides: Partial<ITrackerSessionOptions> = {}, provider: VoltTicketProvider = 'github') {
	const calls: ICall[] = [];
	const sleeps: number[] = [];
	const limits: ITrackerRateLimitInfo[] = [];
	let time = 1_700_000_000_000;
	let authFailures = 0;
	const session = createTrackerSession({
		connectionId: `${provider}:example.com`,
		provider,
		host: 'example.com',
		apiBase: 'https://api.example.com',
		authorize: async () => ({ 'Authorization': `Bearer ${TOKEN}` }),
		logService: new NullLogService(),
		fetch: async (url, init) => {
			const call: ICall = { url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ...(typeof init.body === 'string' ? { body: init.body } : {}) };
			calls.push(call);
			const answer = answers.shift();
			if (!answer) {
				throw new Error('no answer left');
			}
			if (answer instanceof Error) {
				throw answer;
			}
			return typeof answer === 'function' ? answer(call) : answer;
		},
		now: () => time,
		sleep: async ms => { sleeps.push(ms); time += ms; },
		random: () => 0.5,
		onRateLimit: info => limits.push(info),
		onAuthFailure: () => authFailures++,
		...overrides,
	});
	return { session, calls, sleeps, limits, authFailures: () => authFailures, advance: (ms: number) => { time += ms; }, now: () => time };
}

async function rejection(work: Promise<unknown>): Promise<Error> {
	try {
		await work;
	} catch (err) {
		return err as Error;
	}
	throw new Error('expected a rejection');
}

suite('Volt tracker session', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('joins the path to the API base, appends the query and sends the credential as a header only', async () => {
		const { session, calls } = harness([json(200, { ok: true })]);
		const answer = await session.request<{ ok: boolean }>({ url: '/repos/acme/app/issues', query: { state: 'open', page: 2, skip: undefined, flag: true } });
		assert.deepStrictEqual(answer.data, { ok: true });
		assert.strictEqual(calls[0].url, 'https://api.example.com/repos/acme/app/issues?state=open&page=2&flag=true');
		assert.strictEqual(calls[0].headers['Authorization'], `Bearer ${TOKEN}`);
		assert.strictEqual(calls[0].headers['User-Agent'], 'Volt');
		assert.ok(!calls[0].url.includes(TOKEN));
	});

	test('identical GETs in flight share one request', async () => {
		let release!: (response: Response) => void;
		const gate = new Promise<Response>(resolve => { release = resolve; });
		const { session, calls } = harness([() => gate]);
		const first = session.request({ url: '/user' });
		const second = session.request({ url: '/user' });
		release(json(200, { login: 'ada' }));
		assert.deepStrictEqual((await first).data, { login: 'ada' });
		assert.deepStrictEqual((await second).data, { login: 'ada' });
		assert.strictEqual(calls.length, 1);
	});

	test('revalidates with the ETag and answers a 304 from memory', async () => {
		const { session, calls } = harness([json(200, [1, 2], { 'ETag': '"abc"' }), json(304, undefined)]);
		assert.deepStrictEqual((await session.request({ url: '/issues' })).data, [1, 2]);
		assert.deepStrictEqual((await session.request({ url: '/issues' })).data, [1, 2]);
		assert.strictEqual(calls.length, 2);
		assert.strictEqual(calls[0].headers['If-None-Match'], undefined);
		assert.strictEqual(calls[1].headers['If-None-Match'], '"abc"');
	});

	test('answers from memory within maxAgeMs, and a write clears the cache', async () => {
		const { session, calls, advance } = harness([json(200, { n: 1 }), json(200, { n: 2 }), json(201, { id: 9 }), json(200, { n: 3 })]);
		assert.deepStrictEqual((await session.request({ url: '/meta', maxAgeMs: 60_000 })).data, { n: 1 });
		assert.deepStrictEqual((await session.request({ url: '/meta', maxAgeMs: 60_000 })).data, { n: 1 });
		assert.strictEqual(calls.length, 1);
		advance(61_000);
		assert.deepStrictEqual((await session.request({ url: '/meta', maxAgeMs: 60_000 })).data, { n: 2 });
		await session.request({ method: 'POST', url: '/issues', body: { title: 'x' } });
		assert.strictEqual(calls[2].body, '{"title":"x"}');
		assert.strictEqual(calls[2].headers['Content-Type'], 'application/json');
		assert.deepStrictEqual((await session.request({ url: '/meta', maxAgeMs: 60_000 })).data, { n: 3 });
		assert.strictEqual(calls.length, 4);
	});

	test('waits Retry-After on a 429 and tries again, for a write too', async () => {
		const { session, calls, sleeps } = harness([json(429, {}, { 'Retry-After': '7' }), json(200, { done: true })]);
		assert.deepStrictEqual((await session.request({ method: 'POST', url: '/comments', body: {} })).data, { done: true });
		assert.strictEqual(calls.length, 2);
		assert.strictEqual(sleeps.length, 1);
		assert.ok(sleeps[0] >= 7000 && sleeps[0] < 7500, String(sleeps[0]));
	});

	test('a GitHub 403 with no requests left is a rate limit; a far reset is not waited for', async () => {
		const state = harness([]);
		const reset = Math.round(state.now() / 1000) + 600;
		const { session, calls, sleeps, limits } = harness([json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(reset) })]);
		const err = await rejection(session.request({ url: '/user' }));
		assert.strictEqual(voltTicketErrorCode(err), 'rateLimit');
		assert.match(err.message, /GitHub Issues is rate limiting requests\. It resets in about 10 minutes/);
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(sleeps, []);
		assert.deepStrictEqual(limits, [{ remaining: 0, limit: 5000, resetAt: reset * 1000 }]);
	});

	test('retries a GET on a network error and on 503, twice at most; never a write', async () => {
		const read = harness([new TypeError('fetch failed'), json(503, {}), json(200, { ok: 1 })]);
		assert.deepStrictEqual((await read.session.request({ url: '/x' })).data, { ok: 1 });
		assert.strictEqual(read.calls.length, 3);
		assert.strictEqual(read.sleeps.length, 2);
		assert.ok(read.sleeps[1] > read.sleeps[0]);

		const down = harness([new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed')]);
		assert.strictEqual(voltTicketErrorCode(await rejection(down.session.request({ url: '/x' }))), 'network');
		assert.strictEqual(down.calls.length, 3);

		const write = harness([new TypeError('fetch failed')]);
		assert.strictEqual(voltTicketErrorCode(await rejection(write.session.request({ method: 'PATCH', url: '/x', body: {} }))), 'network');
		assert.strictEqual(write.calls.length, 1);
	});

	test('maps each failure to its code, in a sentence that names the tracker', async () => {
		const unauthorized = harness([json(401, { message: 'Bad credentials' })]);
		const err = await rejection(unauthorized.session.request({ url: '/user' }));
		assert.strictEqual(voltTicketErrorCode(err), 'auth');
		assert.match(err.message, /GitHub Issues refused the credentials/);
		assert.strictEqual(unauthorized.authFailures(), 1);

		assert.strictEqual(voltTicketErrorCode(await rejection(harness([json(403, {})]).session.request({ url: '/x' }))), 'notFound');
		assert.strictEqual(voltTicketErrorCode(await rejection(harness([json(403, {})], {}, 'jira').session.request({ url: '/x' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(harness([json(404, {})], {}, 'linear').session.request({ url: '/x' }))), 'notFound');

		const invalid = await rejection(harness([json(422, { message: 'Validation Failed' })]).session.request({ method: 'POST', url: '/x', body: {} }));
		assert.strictEqual(voltTicketErrorCode(invalid), 'failed');
		assert.match(invalid.message, /GitHub Issues answered 422: Validation Failed\./);
	});

	test('no thrown message carries the token, even when the tracker echoes it', async () => {
		const answers = [
			json(401, { message: `Bad credentials: Bearer ${TOKEN}` }),
			json(400, { message: `token ${TOKEN} is not valid here` }),
			json(500, { errorMessages: [`saw ${TOKEN}`] }),
			new Error(`connect failed for ${TOKEN}`),
		];
		for (const answer of answers) {
			const { session } = harness([answer]);
			const err = await rejection(session.request({ method: 'POST', url: '/x', body: {} }));
			assert.ok(!err.message.includes(TOKEN), err.message);
			assert.ok(!err.message.includes('SECRET'), err.message);
		}
	});

	test('graphql resolves to data and turns errors into ticket errors', async () => {
		const ok = harness([json(200, { data: { viewer: { id: 'u1' } } })], {}, 'linear');
		assert.deepStrictEqual(await ok.session.graphql('query { viewer { id } }', { a: 1 }), { viewer: { id: 'u1' } });
		assert.strictEqual(ok.calls[0].method, 'POST');
		assert.strictEqual(ok.calls[0].url, 'https://api.example.com');
		assert.deepStrictEqual(JSON.parse(ok.calls[0].body!), { query: 'query { viewer { id } }', variables: { a: 1 } });

		const missing = harness([json(200, { errors: [{ message: 'Entity not found: Issue' }] })], {}, 'linear');
		assert.strictEqual(voltTicketErrorCode(await rejection(missing.session.graphql('query { issue { id } }'))), 'notFound');

		const refused = harness([json(200, { errors: [{ message: 'Nope', extensions: { code: 'AUTHENTICATION_ERROR' } }] })], {}, 'linear');
		assert.strictEqual(voltTicketErrorCode(await rejection(refused.session.graphql('query { viewer { id } }'))), 'auth');
		assert.strictEqual(refused.authFailures(), 1);

		// Linear answers a rate limit as a 400 with the code in the body.
		const limited = harness([json(400, { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, { 'retry-after': '120' })], {}, 'linear');
		assert.strictEqual(voltTicketErrorCode(await rejection(limited.session.graphql('query { viewer { id } }'))), 'rateLimit');
	});

	test('a graphql query leaves the cache alone; a mutation clears it', async () => {
		const { session, calls } = harness([json(200, { n: 1 }), json(200, { data: {} }), json(200, { data: {} }), json(200, { n: 2 })]);
		await session.request({ url: '/meta', maxAgeMs: 60_000 });
		await session.graphql('query { a }');
		await session.request({ url: '/meta', maxAgeMs: 60_000 });
		assert.strictEqual(calls.length, 2);
		await session.graphql('mutation { b }');
		assert.deepStrictEqual((await session.request({ url: '/meta', maxAgeMs: 60_000 })).data, { n: 2 });
	});

	test('reads each tracker family of rate limit headers', () => {
		const now = 1_700_000_000_000;
		assert.deepStrictEqual(readRateLimit('github', { 'x-ratelimit-remaining': '12', 'x-ratelimit-limit': '60', 'x-ratelimit-reset': '1700000300' }, now).info, { remaining: 12, limit: 60, resetAt: 1_700_000_300_000 });
		assert.deepStrictEqual(readRateLimit('gitlab', { 'ratelimit-remaining': '3', 'ratelimit-limit': '600', 'ratelimit-reset': '1700000060' }, now).info, { remaining: 3, limit: 600, resetAt: 1_700_000_060_000 });
		assert.deepStrictEqual(readRateLimit('linear', { 'x-ratelimit-requests-remaining': '1499', 'x-ratelimit-requests-limit': '1500', 'x-ratelimit-requests-reset': '1700003600000' }, now).info, { remaining: 1499, limit: 1500, resetAt: 1_700_003_600_000 });
		assert.deepStrictEqual(readRateLimit('jira', { 'x-ratelimit-remaining': '0', 'retry-after': '30' }, now), { info: { remaining: 0, resetAt: now + 30_000 }, retryAfterMs: 30_000 });
		assert.deepStrictEqual(readRateLimit('trello', {}, now), {});
	});
});
