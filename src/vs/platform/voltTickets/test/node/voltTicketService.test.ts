/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IVoltTicketRef, ticketKey, voltTicketErrorCode, voltTicketErrorMessage, VoltTicketProvider } from '../../common/voltTickets.js';
import { IVoltTrackerIssue, IVoltTrackerIssueDetail, IVoltTrackerIssueQuery, VoltTrackerRelationKind } from '../../common/voltTrackers.js';
import { ITrackerAdapter, ITrackerSession } from '../../node/trackers/trackerAdapter.js';
import { ITrackerSecretStore } from '../../node/trackers/trackerVault.js';
import { VoltTicketCliToken, VoltTicketService, VoltTrackerAdapters } from '../../node/voltTicketService.js';

const LINEAR_KEY = 'lin_api_SECRETSECRETSECRET';
const JIRA_TOKEN = 'ATATT3xSECRETSECRET';
const TRELLO_TOKEN = 'ATTASECRETSECRETSECRET';
const GH_TOKEN = 'gho_SECRETSECRETSECRET';

function detail(provider: VoltTicketProvider, session: ITrackerSession, ref: IVoltTicketRef, title = 'A ticket'): IVoltTrackerIssueDetail {
	return {
		key: ticketKey(ref), ref, label: ref.id, title, url: `https://${ref.host}/${ref.id}`, state: 'open', stateName: 'Open', assignees: [], labels: [],
		id: ref.id, connectionId: session.connectionId, status: { id: 'open', name: 'Open', category: 'open' }, assigneeUsers: [], labelItems: [], groupings: [],
		body: '', comments: [], commentCount: 0, pullRequests: [], children: [], transitions: [], activity: [],
	};
}

/** An adapter that asks `/me` for the account and records what it was asked. */
class FakeAdapter implements ITrackerAdapter {
	readonly queries: IVoltTrackerIssueQuery[] = [];
	readonly sessions: ITrackerSession[] = [];

	constructor(readonly provider: VoltTicketProvider) { }

	async account(session: ITrackerSession) {
		const answer = await session.request<{ id: string; name: string }>({ url: '/me' });
		return { id: answer.data.id, name: answer.data.name };
	}
	async workspaces(session: ITrackerSession) {
		await session.request({ url: '/workspaces' });
		return [{ id: 'w1', name: 'Acme' }];
	}
	async containers() { return { items: [] }; }
	async groupings() { return []; }
	async containerMeta() { return { statuses: [], labels: [], members: [], priorities: [] }; }
	async issues(session: ITrackerSession, query: IVoltTrackerIssueQuery) {
		this.queries.push(query);
		this.sessions.push(session);
		await session.request({ url: '/issues' });
		const ref: IVoltTicketRef = { provider: this.provider, host: session.host, ...(query.containerId ? { scope: query.containerId } : {}), id: '1' };
		return { items: [detail(this.provider, session, ref) as IVoltTrackerIssue] };
	}
	async issue(session: ITrackerSession, ref: IVoltTicketRef) {
		this.sessions.push(session);
		await session.request({ url: `/issues/${ref.id}` });
		return detail(this.provider, session, ref);
	}
	async updateIssue(session: ITrackerSession, ref: IVoltTicketRef) { return detail(this.provider, session, ref, 'Changed'); }
	async addComment() { }
	async linkPullRequest() { }
	async createIssue(session: ITrackerSession) { return detail(this.provider, session, { provider: this.provider, host: session.host, id: 'NEW-1' }); }
	readonly deleted: IVoltTicketRef[] = [];
	readonly linked: { ref: IVoltTicketRef; target: IVoltTicketRef; kind: VoltTrackerRelationKind; connectionId: string }[] = [];
	async deleteIssue(session: ITrackerSession, ref: IVoltTicketRef) {
		await session.request({ method: 'DELETE', url: `/issues/${ref.id}` });
		this.deleted.push(ref);
	}
	async linkIssues(session: ITrackerSession, ref: IVoltTicketRef, target: IVoltTicketRef, kind: VoltTrackerRelationKind) {
		this.linked.push({ ref, target, kind, connectionId: session.connectionId });
	}
}

class MemoryStore implements ITrackerSecretStore {
	text: string | undefined;
	async read() { return this.text; }
	async write(text: string) { this.text = text; }
}

interface ICall {
	readonly url: string;
	readonly headers: Record<string, string>;
}

suite('Volt ticket service', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: { cli?: VoltTicketCliToken; store?: MemoryStore; respond?: (call: ICall) => Response | undefined } = {}) {
		const calls: ICall[] = [];
		const store = options.store ?? new MemoryStore();
		const adapters: VoltTrackerAdapters = {
			github: new FakeAdapter('github'), gitlab: new FakeAdapter('gitlab'), linear: new FakeAdapter('linear'), jira: new FakeAdapter('jira'), trello: new FakeAdapter('trello'), merge: new FakeAdapter('merge'),
			sentry: new FakeAdapter('sentry'), asana: new FakeAdapter('asana'), clickup: new FakeAdapter('clickup'), shortcut: new FakeAdapter('shortcut'), youtrack: new FakeAdapter('youtrack'),
		};
		let status = 200;
		const service = disposables.add(new VoltTicketService(
			async () => ({}),
			new NullLogService(),
			store,
			async (url, init) => {
				const call = { url, headers: init.headers as Record<string, string> };
				calls.push(call);
				const custom = options.respond?.(call);
				if (custom) {
					return custom;
				}
				return status === 200
					? new Response(JSON.stringify({ id: 'u1', name: 'Ada' }), { status: 200 })
					: new Response(JSON.stringify({ message: 'no' }), { status });
			},
			options.cli ?? (async () => undefined),
			adapters,
		));
		let changes = 0;
		disposables.add(service.onDidChangeConnections(() => changes++));
		return { service, store, calls, adapters: adapters as Record<VoltTicketProvider, FakeAdapter>, answer: (next: number) => { status = next; }, changes: () => changes };
	}

	async function rejection(work: Promise<unknown>): Promise<Error> {
		try {
			await work;
		} catch (err) {
			return err as Error;
		}
		throw new Error('expected a rejection');
	}

	test('deleteIssue and linkIssues go to the ticket\'s connection; a relation needs two tickets of one connection', async () => {
		const { service, adapters, calls } = setup();
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		const ref: IVoltTicketRef = { provider: 'linear', host: 'linear.app', id: 'ENG-12' };
		const target: IVoltTicketRef = { provider: 'linear', host: 'linear.app', id: 'ENG-30' };

		await service.deleteIssue(ref);
		assert.deepStrictEqual(adapters.linear.deleted, [ref]);
		const sent = calls[calls.length - 1];
		assert.strictEqual(sent.url, 'https://api.linear.app/graphql/issues/ENG-12');
		assert.strictEqual(sent.headers['Authorization'], LINEAR_KEY);

		await service.linkIssues(ref, target, 'blockedBy');
		assert.deepStrictEqual(adapters.linear.linked, [{ ref, target, kind: 'blockedBy', connectionId: 'linear:linear.app' }]);

		assert.strictEqual(voltTicketErrorCode(await rejection(service.linkIssues(ref, { provider: 'jira', host: 'acme.atlassian.net', id: 'PROJ-1' }, 'relates'))), 'unsupported');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.linkIssues(ref, ref, 'relates'))), 'failed');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.linkIssues(ref, target, 'parent' as VoltTrackerRelationKind))), 'failed');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.linkIssues(ref, { provider: 'linear' } as IVoltTicketRef, 'relates'))), 'failed');
		assert.strictEqual(adapters.linear.linked.length, 1);
		// No connection for the ticket's tracker: nothing is sent.
		assert.strictEqual(voltTicketErrorCode(await rejection(service.deleteIssue({ provider: 'trello', host: 'trello.com', id: 'abc' }))), 'auth');
		assert.deepStrictEqual(adapters.trello.deleted, []);
	});

	test('Merge: each linked account is its own connection, signed with the API key and the account token', async () => {
		const MERGE_KEY = 'merge_SECRETSECRETSECRET';
		const ACCOUNT_A = 'acct_SECRETSECRETAAAA';
		const ACCOUNT_B = 'acct_SECRETSECRETBBBB';
		const { service, store, calls, adapters } = setup({
			respond: call => call.url.endsWith('/me') ? new Response(JSON.stringify(call.headers['X-Account-Token'] === ACCOUNT_A ? { id: 'aaaa-1111', name: 'Asana' } : { id: 'bbbb-2222', name: 'ClickUp' }), { status: 200 }) : undefined,
		});
		assert.strictEqual(voltTicketErrorCode(await rejection(service.connect({ provider: 'merge', auth: 'token', token: MERGE_KEY }))), 'failed');

		const first = await service.connect({ provider: 'merge', auth: 'token', token: MERGE_KEY, accountToken: ACCOUNT_A });
		const second = await service.connect({ provider: 'merge', auth: 'token', host: 'api-eu.merge.dev', token: MERGE_KEY, accountToken: ACCOUNT_B });
		assert.strictEqual(first.id, 'merge:api.merge.dev/aaaa-1111');
		assert.strictEqual(second.id, 'merge:api-eu.merge.dev/bbbb-2222');
		assert.strictEqual(calls[0].url, 'https://api.merge.dev/api/ticketing/v1/me');
		assert.strictEqual(calls[0].headers['Authorization'], `Bearer ${MERGE_KEY}`);
		assert.strictEqual(calls[0].headers['X-Account-Token'], ACCOUNT_A);
		assert.strictEqual(calls[1].url, 'https://api-eu.merge.dev/api/ticketing/v1/me');
		const listed = JSON.stringify(await service.connections());
		assert.ok(!listed.includes(MERGE_KEY) && !listed.includes(ACCOUNT_A) && !listed.includes(ACCOUNT_B));
		assert.ok(store.text?.includes(ACCOUNT_A));

		// A ref's scope is the linked account: it picks the connection, and so the account token.
		await service.issue({ provider: 'merge', host: 'api-eu.merge.dev', scope: 'bbbb-2222', id: 't-1' });
		const read = calls[calls.length - 1];
		assert.strictEqual(read.url, 'https://api-eu.merge.dev/api/ticketing/v1/issues/t-1');
		assert.strictEqual(read.headers['X-Account-Token'], ACCOUNT_B);
		assert.strictEqual(adapters.merge.sessions[adapters.merge.sessions.length - 1].connectionId, 'merge:api-eu.merge.dev/bbbb-2222');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.issue({ provider: 'merge', host: 'api.merge.dev', scope: 'cccc-3333', id: 't-1' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.issue({ provider: 'merge', host: 'api.merge.dev', id: 't-1' }))), 'failed');

		await service.disconnect(first.id);
		assert.deepStrictEqual((await service.connections()).map(item => item.id), [second.id]);
	});

	test('connect asks the tracker who it is, then stores; the answer has no secret', async () => {
		const { service, store, calls, changes } = setup();
		const made = await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		assert.strictEqual(made.id, 'linear:linear.app');
		assert.deepStrictEqual(made.account, { id: 'u1', name: 'Ada' });
		assert.strictEqual(made.health, 'ok');
		assert.strictEqual(made.auth, 'token');
		assert.strictEqual(calls[0].url, 'https://api.linear.app/graphql/me');
		assert.strictEqual(calls[0].headers['Authorization'], LINEAR_KEY);
		assert.strictEqual(changes(), 1);
		assert.ok(store.text?.includes(LINEAR_KEY));

		const listed = await service.connections();
		assert.deepStrictEqual(listed.map(item => item.id), ['linear:linear.app']);
		assert.ok(!JSON.stringify(listed).includes(LINEAR_KEY));
		assert.ok(!JSON.stringify(made).includes(LINEAR_KEY));
	});

	test('a refused credential stores nothing', async () => {
		const { service, store, answer, changes } = setup();
		answer(401);
		const err = await rejection(service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY }));
		assert.strictEqual(voltTicketErrorCode(err), 'auth');
		assert.ok(!err.message.includes(LINEAR_KEY));
		assert.strictEqual(store.text, undefined);
		assert.deepStrictEqual(await service.connections(), []);
		assert.strictEqual(changes(), 0);
	});

	test('connect says what is missing before asking the tracker', async () => {
		const { service, calls } = setup();
		assert.match(voltTicketErrorMessage(await rejection(service.connect({ provider: 'jira', auth: 'token', token: JIRA_TOKEN }))), /site/);
		assert.match(voltTicketErrorMessage(await rejection(service.connect({ provider: 'trello', auth: 'token', token: TRELLO_TOKEN }))), /API key/);
		assert.match(voltTicketErrorMessage(await rejection(service.connect({ provider: 'linear', auth: 'token' }))), /API key/);
		assert.strictEqual(voltTicketErrorCode(await rejection(service.connect({ provider: 'linear', auth: 'cli' }))), 'unsupported');
		assert.strictEqual(calls.length, 0);
	});

	test('each tracker gets its own credential header, and none gets it in the URL', async () => {
		const { service, calls } = setup({ cli: async (provider, host) => host === 'ghe.acme.dev' || provider === 'gitlab' ? GH_TOKEN : undefined });
		await service.connect({ provider: 'jira', auth: 'token', host: 'https://Acme.atlassian.net/', email: 'ada@acme.dev', token: JIRA_TOKEN });
		await service.connect({ provider: 'jira', auth: 'token', host: 'jira.acme.dev', token: JIRA_TOKEN });
		await service.connect({ provider: 'trello', auth: 'token', apiKey: 'key123456', token: TRELLO_TOKEN });
		await service.connect({ provider: 'gitlab', auth: 'token', token: 'glpat-SECRETSECRET' });
		await service.connect({ provider: 'github', auth: 'cli', host: 'ghe.acme.dev' });
		await service.connect({ provider: 'gitlab', auth: 'cli', host: 'gitlab.acme.dev' });
		assert.strictEqual(calls[0].url, 'https://acme.atlassian.net/me');
		assert.strictEqual(calls[0].headers['Authorization'], `Basic ${Buffer.from(`ada@acme.dev:${JIRA_TOKEN}`).toString('base64')}`);
		assert.strictEqual(calls[1].headers['Authorization'], `Bearer ${JIRA_TOKEN}`);
		assert.strictEqual(calls[2].headers['Authorization'], `OAuth oauth_consumer_key="key123456", oauth_token="${TRELLO_TOKEN}"`);
		assert.strictEqual(calls[3].headers['PRIVATE-TOKEN'], 'glpat-SECRETSECRET');
		assert.strictEqual(calls[4].url, 'https://ghe.acme.dev/api/v3/me');
		assert.strictEqual(calls[4].headers['Authorization'], `Bearer ${GH_TOKEN}`);
		assert.strictEqual(calls[4].headers['X-GitHub-Api-Version'], '2022-11-28');
		assert.strictEqual(calls[5].headers['Authorization'], `Bearer ${GH_TOKEN}`);
		assert.ok(calls.every(call => !/SECRET|key123456/.test(call.url)));

		const listed = await service.connections();
		assert.deepStrictEqual(listed.map(item => `${item.id} ${item.auth}`), [
			'jira:acme.atlassian.net token', 'jira:jira.acme.dev token', 'trello:trello.com token', 'gitlab:gitlab.com token', 'github:ghe.acme.dev cli', 'gitlab:gitlab.acme.dev cli',
		]);
		assert.ok(!/SECRET|key123456/.test(JSON.stringify(listed)));
	});

	test('a command line login that is not signed in connects nothing', async () => {
		const { service, store } = setup();
		const err = await rejection(service.connect({ provider: 'github', auth: 'cli', host: 'ghe.acme.dev' }));
		assert.strictEqual(voltTicketErrorCode(err), 'auth');
		assert.match(err.message, /gh auth login --hostname ghe\.acme\.dev/);
		assert.strictEqual(store.text, undefined);
	});

	test('the gh login on github.com is a connection without connecting anything', async () => {
		const { service, store, calls } = setup({ cli: async (provider, host) => provider === 'github' && host === 'github.com' ? GH_TOKEN : undefined });
		const changed = Event.toPromise(service.onDidChangeConnections);
		const first = await service.connections();
		assert.deepStrictEqual(first.map(item => [item.id, item.auth]), [['github:github.com', 'cli']]);
		// Whose login it is arrives in the background.
		await changed;
		const [connection] = await service.connections();
		assert.deepStrictEqual(connection.account, { id: 'u1', name: 'Ada' });
		assert.strictEqual(connection.health, 'ok');
		assert.strictEqual(calls[0].url, 'https://api.github.com/me');
		assert.strictEqual(calls[0].headers['Authorization'], `Bearer ${GH_TOKEN}`);
		assert.strictEqual(store.text, undefined);
		assert.ok(!JSON.stringify(connection).includes(GH_TOKEN));

		assert.deepStrictEqual(await service.workspaces('github:github.com'), [{ id: 'w1', name: 'Acme' }]);

		// Disconnected, it stays away though gh is still signed in.
		await service.disconnect('github:github.com');
		assert.deepStrictEqual(await service.connections(), []);
	});

	test('an unknown connection asks the user to connect the tracker', async () => {
		const { service } = setup();
		const err = await rejection(service.workspaces('linear:linear.app'));
		assert.strictEqual(voltTicketErrorCode(err), 'auth');
		assert.strictEqual(voltTicketErrorMessage(err), 'Connect Linear first, in Volt Settings > Integrations.');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.issue({ provider: 'jira', host: 'acme.atlassian.net', id: 'PROJ-1' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.workspaces('nonsense'))), 'failed');
	});

	test('a request the tracker refuses marks the connection expired, once', async () => {
		const { service, answer, changes } = setup();
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		assert.strictEqual(changes(), 1);
		answer(401);
		assert.strictEqual(voltTicketErrorCode(await rejection(service.workspaces('linear:linear.app'))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.workspaces('linear:linear.app'))), 'auth');
		const [connection] = await service.connections();
		assert.strictEqual(connection.health, 'expired');
		assert.match(connection.problem ?? '', /Linear refused the credentials/);
		assert.strictEqual(changes(), 2);
	});

	test('check reports health and brings an expired connection back', async () => {
		const { service, store, answer } = setup();
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		answer(401);
		const expired = await service.check('linear:linear.app');
		assert.strictEqual(expired.health, 'expired');
		assert.ok(expired.problem);
		assert.ok(!JSON.stringify(expired).includes(LINEAR_KEY));
		assert.strictEqual(JSON.parse(store.text!).connections[0].connection.health, 'expired');

		answer(200);
		const ok = await service.check('linear:linear.app');
		assert.strictEqual(ok.health, 'ok');
		assert.strictEqual(ok.problem, undefined);
		assert.strictEqual((await service.connections())[0].health, 'ok');
	});

	test('reports the rate limit the tracker last named', async () => {
		const { service } = setup({
			respond: call => call.url.endsWith('/workspaces')
				? new Response('[]', { status: 200, headers: { 'x-ratelimit-requests-remaining': '1200', 'x-ratelimit-requests-limit': '1500', 'x-ratelimit-requests-reset': '1700003600000' } })
				: undefined,
		});
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		await service.workspaces('linear:linear.app');
		assert.deepStrictEqual((await service.connections())[0].rateLimit, { remaining: 1200, limit: 1500, resetAt: 1_700_003_600_000 });
	});

	test('disconnect forgets the connection and its secret', async () => {
		const { service, store } = setup();
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		await service.disconnect('linear:linear.app');
		assert.deepStrictEqual(await service.connections(), []);
		assert.ok(!store.text?.includes(LINEAR_KEY));
		assert.strictEqual(voltTicketErrorCode(await rejection(service.workspaces('linear:linear.app'))), 'auth');
	});

	test('connections outlive the service', async () => {
		const first = setup();
		await first.service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		const second = setup({ store: first.store });
		assert.deepStrictEqual((await second.service.connections()).map(item => item.id), ['linear:linear.app']);
		await second.service.workspaces('linear:linear.app');
		assert.strictEqual(second.calls[0].headers['Authorization'], LINEAR_KEY);
	});

	test('adoptCredentials turns stored logins into connections, skipping what exists or fails', async () => {
		const { service, calls } = setup({
			respond: call => call.url.startsWith('https://api.trello.com') ? new Response('{}', { status: 401 }) : undefined,
		});
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		const before = calls.length;
		await service.adoptCredentials([
			{ provider: 'linear', token: 'lin_api_OTHEROTHEROTHER' },
			{ provider: 'jira', host: 'acme.atlassian.net', email: 'ada@acme.dev', token: JIRA_TOKEN },
			{ provider: 'trello', apiKey: 'key123456', token: TRELLO_TOKEN },
			{ provider: 'jira', token: JIRA_TOKEN },
		]);
		assert.deepStrictEqual((await service.connections()).map(item => item.id), ['linear:linear.app', 'jira:acme.atlassian.net']);
		// Linear was there already: nothing was asked for it. Jira with no site is skipped.
		assert.deepStrictEqual(calls.slice(before).map(call => new URL(call.url).host), ['acme.atlassian.net', 'api.trello.com']);
		await service.workspaces('linear:linear.app');
		assert.strictEqual(calls[calls.length - 1].headers['Authorization'], LINEAR_KEY);
	});

	test('read and list keep their meaning for existing callers', async () => {
		const { service, adapters } = setup({ cli: async () => GH_TOKEN });
		await service.connect({ provider: 'linear', auth: 'token', token: LINEAR_KEY });
		await service.connect({ provider: 'jira', auth: 'token', host: 'acme.atlassian.net', token: JIRA_TOKEN });

		const ticket = await service.read({ ref: { provider: 'linear', host: 'linear.app', id: 'ENG-12' } });
		assert.strictEqual(ticket.label, 'ENG-12');

		const repo = await service.list({ provider: 'github', scope: 'acme/app', limit: 5 });
		assert.strictEqual(repo.length, 1);
		assert.deepStrictEqual(adapters.github.queries[0], { connectionId: 'github:github.com', containerId: 'acme/app', states: ['open', 'started'], sort: 'updated', limit: 5 });

		await service.list({ provider: 'linear' });
		assert.deepStrictEqual(adapters.linear.queries[0], { connectionId: 'linear:linear.app', assignee: 'me', states: ['open', 'started'], sort: 'updated', limit: 30 });

		// Jira with no site named reads the site that is connected.
		await service.list({ provider: 'jira' });
		assert.strictEqual(adapters.jira.queries[0].connectionId, 'jira:acme.atlassian.net');

		assert.strictEqual(voltTicketErrorCode(await rejection(service.list({ provider: 'trello' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.read({ ref: { provider: 'github', host: 'github.com', id: '1' } }))), 'failed');
	});

	test('a public GitHub repository reads with no login, and nothing else does', async () => {
		const { service, calls, adapters } = setup();
		const ref: IVoltTicketRef = { provider: 'github', host: 'github.com', scope: 'acme/app', id: '7' };
		const ticket = await service.issue(ref);
		assert.strictEqual(ticket.connectionId, 'github:github.com');
		assert.strictEqual(calls[0].headers['Authorization'], undefined);
		assert.strictEqual(calls[0].headers['Accept'], 'application/vnd.github+json');
		assert.strictEqual(adapters.github.sessions[0].connectionId, 'github:github.com');

		assert.strictEqual((await service.list({ provider: 'github', scope: 'acme/app' })).length, 1);
		assert.deepStrictEqual(await service.connections(), []);

		assert.strictEqual(voltTicketErrorCode(await rejection(service.updateIssue(ref, { title: 'x' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.issues({ connectionId: 'github:github.com', assignee: 'me' }))), 'auth');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.issue({ provider: 'gitlab', host: 'gitlab.com', scope: 'acme/app', id: '7' }))), 'auth');
	});

	test('GitHub and Trello have no browser sign-in', async () => {
		const { service } = setup();
		assert.strictEqual(voltTicketErrorCode(await rejection(service.startOAuth({ provider: 'github', clientId: 'x' }))), 'unsupported');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.startOAuth({ provider: 'trello', clientId: 'x' }))), 'unsupported');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.startOAuth({ provider: 'jira', clientId: 'x' }))), 'failed');
		assert.strictEqual(voltTicketErrorCode(await rejection(service.finishOAuth('nothing'))), 'failed');
	});

	test('a browser sign-in becomes a connection, and its token is renewed with the rotated refresh token kept', async () => {
		let issued = 0;
		const state = setup({
			respond: call => {
				if (call.url === 'https://api.linear.app/oauth/token') {
					return new Response(JSON.stringify({ access_token: `access-${++issued}`, refresh_token: `refresh-${issued}`, expires_in: 30 }), { status: 200 });
				}
				return undefined;
			},
		});
		const { service, calls, store } = state;
		const start = await service.startOAuth({ provider: 'linear', clientId: 'client-1' });
		const authorize = new URL(start.url);
		assert.strictEqual(authorize.origin + authorize.pathname, 'https://linear.app/oauth/authorize');
		assert.strictEqual(authorize.searchParams.get('scope'), 'read,write');
		assert.strictEqual(authorize.searchParams.get('code_challenge_method'), 'S256');
		assert.ok(authorize.searchParams.get('code_challenge'));
		assert.strictEqual(authorize.searchParams.get('state'), start.state);
		const redirect = authorize.searchParams.get('redirect_uri')!;
		assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

		const finished = service.finishOAuth(start.state);
		const wrong = await fetch(`${redirect}?code=abc&state=wrong`);
		assert.strictEqual(wrong.status, 400);
		const page = await fetch(`${redirect}?code=abc&state=${start.state}`);
		assert.strictEqual(page.status, 200);
		assert.match(await page.text(), /You can close this tab and return to Volt/);

		const connection = await finished;
		assert.strictEqual(connection.id, 'linear:linear.app');
		assert.strictEqual(connection.auth, 'oauth');
		assert.ok(connection.expiresAt);
		assert.ok(!/access-|refresh-/.test(JSON.stringify(connection)));
		// The token expires within the renewal margin, so each request renews it: the new refresh token is stored each time.
		const me = calls.find(call => call.url.endsWith('/me'))!;
		assert.strictEqual(me.headers['Authorization'], 'Bearer access-2');
		await service.workspaces('linear:linear.app');
		assert.strictEqual(calls[calls.length - 1].headers['Authorization'], 'Bearer access-3');
		const grants = Object.values(JSON.parse(store.text!).grants) as { refreshToken: string; clientId: string }[];
		assert.strictEqual(grants.length, 1);
		assert.strictEqual(grants[0].refreshToken, 'refresh-3');
		assert.strictEqual(grants[0].clientId, 'client-1');

		await service.disconnect('linear:linear.app');
		assert.deepStrictEqual(JSON.parse(store.text!).grants, {});
	});
});
