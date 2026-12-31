/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IVoltTicketRef, TICKET_BODY_CHARS, TICKET_COMMENT_CHARS, TICKET_COMMENTS, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { IVoltTrackerIssueChange, IVoltTrackerIssueQuery } from '../../common/voltTrackers.js';
import { SENTRY_PRIORITIES, SENTRY_STATUSES, sentryNextCursor, SentryTracker } from '../../node/trackers/sentryTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession, trackerApiBase } from '../../node/trackers/trackerAdapter.js';
import { createTrackerSession } from '../../node/trackers/trackerSession.js';

const TOKEN = 't0ken-do-not-leak';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

/** An answer with a `Link` header, as Sentry pages. */
class Paged {
	constructor(readonly data: unknown, readonly next: string, readonly more: boolean) { }
	get link(): string {
		return `<https://sentry.io/api/0/x/?&cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", <https://sentry.io/api/0/x/?&cursor=${this.next}>; rel="next"; results="${this.more}"; cursor="${this.next}"`;
	}
}

/** A session that answers by `METHOD path` and remembers what it was asked. */
class FakeSession implements ITrackerSession {
	readonly connectionId = 'sentry:sentry.io';
	readonly host = 'sentry.io';
	readonly apiBase = 'https://sentry.io/api/0';
	readonly account = { id: '1', name: 'Ada' };
	readonly calls: ITrackerRequest[] = [];

	constructor(private readonly answers: Record<string, Answer>) { }

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		this.calls.push(request);
		const key = `${request.method ?? 'GET'} ${request.url}`;
		if (!Object.hasOwn(this.answers, key)) {
			throw new VoltTicketError('notFound', `No canned answer for ${key}`);
		}
		const canned = this.answers[key];
		const answer = typeof canned === 'function' ? canned(request) : canned;
		return answer instanceof Paged
			? { status: 200, headers: { link: answer.link }, data: answer.data as T }
			: { status: 200, headers: {}, data: answer as T };
	}

	async graphql<T = unknown>(): Promise<T> {
		throw new Error('Sentry has no GraphQL');
	}
}

const ISSUES = '/organizations/acme/issues/';
const ISSUE = '/organizations/acme/issues/4509876/';
const ref: IVoltTicketRef = { provider: 'sentry', host: 'sentry.io', scope: 'acme', id: '4509876' };

const ROW = {
	id: '4509876', shortId: 'SHOPFRONT-3F', title: 'TypeError: cart is undefined', culprit: 'checkout in total', permalink: 'https://acme.sentry.io/issues/4509876/',
	level: 'error', platform: 'javascript', status: 'unresolved', substatus: 'ongoing', priority: 'high', issueCategory: 'error',
	metadata: { type: 'TypeError', value: 'cart is undefined' }, assignedTo: { type: 'user', id: '2', name: 'Bob', email: 'bob@example.com' },
	project: { id: '7', name: 'Shopfront', slug: 'shopfront' }, count: '150', userCount: 12, numComments: 2,
	firstSeen: '2026-12-01T00:00:00Z', lastSeen: '2026-12-06T00:00:00Z',
};

const EVENT = {
	eventID: 'e1', message: '', release: { version: 'shopfront@1.4.0' }, user: { email: 'customer@example.com' },
	tags: [{ key: 'environment', value: 'production' }, { key: 'level', value: 'error' }],
	entries: [
		{ type: 'breadcrumbs', data: { values: [{ message: 'clicked' }] } },
		{
			type: 'exception', data: {
				values: [
					{ type: 'NetworkError', value: 'offline', stacktrace: { frames: [{ filename: 'src/api.ts', lineNo: 9, function: 'load', inApp: true }] } },
					{
						type: 'TypeError', value: 'cart is undefined', stacktrace: {
							frames: [
								{ filename: 'node_modules/react/index.js', lineNo: 1, function: 'render', inApp: false },
								{ filename: 'src/checkout.ts', lineNo: 40, function: 'submit', inApp: true },
								{ filename: 'src/cart.ts', lineNo: 12, function: 'total', inApp: true },
							],
						},
					},
				],
			},
		},
	],
};

// Newest first, as Sentry lists them.
const NOTES = [
	{ id: '2', user: { name: 'Bob' }, data: { text: 'Second' }, dateCreated: '2026-12-03T00:00:00Z' },
	{ id: '1', user: { name: 'Ada' }, data: { text: 'First' }, dateCreated: '2026-12-02T00:00:00Z' },
];

const MEMBERS = [
	{ id: '901', email: 'ada@example.com', name: 'Ada', pending: false, user: { id: '1', name: 'Ada', email: 'ada@example.com', avatarUrl: 'https://avatars.example/ada' } },
	{ id: '902', email: 'bob@example.com', name: 'Bob', pending: false, user: { id: '2', name: 'Bob', email: 'bob@example.com' } },
	{ id: '903', email: 'new@example.com', name: 'New', pending: true, user: null },
];

const organization = (slug: string, extra: object = {}) => ({ id: `o-${slug}`, slug, name: slug.toUpperCase(), status: { id: 'active' }, links: { organizationUrl: `https://${slug}.sentry.io` }, ...extra });

function detailSession(extra: Record<string, Answer> = {}): FakeSession {
	return new FakeSession({ [`GET ${ISSUE}`]: ROW, [`GET ${ISSUE}events/latest/`]: EVENT, [`GET ${ISSUE}notes/`]: NOTES, ...extra });
}

suite('Volt trackers: Sentry', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const sentry = new SentryTracker();
	const unsupported = (err: unknown) => voltTicketErrorCode(err) === 'unsupported';

	test('reads the next cursor from the Link header only when there is a next page', () => {
		assert.deepStrictEqual([new Paged([], '0:100:0', true).link, new Paged([], '0:100:0', false).link, '', undefined].map(sentryNextCursor), ['0:100:0', undefined, undefined, undefined]);
	});

	test('reads whose token it is, and refuses one with nobody behind it', async () => {
		const session = new FakeSession({ 'GET /': { version: '0', auth: { scopes: ['org:read'] }, user: { id: '1', name: 'Ada', username: 'ada', email: 'ada@example.com', avatarUrl: 'https://avatars.example/ada' } } });
		assert.deepStrictEqual(await sentry.account(session), { id: '1', name: 'Ada', login: 'ada', email: 'ada@example.com', avatarUrl: 'https://avatars.example/ada' });
		await assert.rejects(sentry.account(new FakeSession({ 'GET /': { version: '0', auth: { scopes: [] }, user: null } })), err => voltTicketErrorCode(err) === 'auth');
	});

	test('lists every active organization by its slug', async () => {
		const session = new FakeSession({
			'GET /organizations/': (request: ITrackerRequest) => request.query?.cursor
				? new Paged([organization('beta'), organization('gone', { status: { id: 'pending_deletion' } })], '0:200:0', false)
				: new Paged([organization('acme')], '0:100:0', true),
		});
		assert.deepStrictEqual(await sentry.workspaces(session), [
			{ id: 'acme', name: 'ACME', url: 'https://acme.sentry.io', raw: { id: 'o-acme' } },
			{ id: 'beta', name: 'BETA', url: 'https://beta.sentry.io', raw: { id: 'o-beta' } },
		]);
	});

	test('pages an organization\'s projects', async () => {
		const session = new FakeSession({
			'GET /organizations/acme/projects/': (request: ITrackerRequest) => request.query?.cursor === '0:100:0'
				? new Paged([{ id: '8', slug: 'api', name: 'API' }], '0:200:0', false)
				: new Paged([{ id: '7', slug: 'shopfront', name: 'Shopfront', platform: 'javascript' }], '0:100:0', true),
		});
		const first = await sentry.containers(session, 'acme', undefined);
		assert.deepStrictEqual(first, { items: [{ id: 'acme/shopfront', workspaceId: 'acme', name: 'Shopfront', key: 'shopfront', groupingKinds: [], raw: { id: '7', platform: 'javascript' } }], cursor: '0:100:0' });
		const second = await sentry.containers(session, 'acme', first.cursor);
		assert.deepStrictEqual([second.items.map(item => item.id), second.cursor], [['acme/api'], undefined]);
	});

	test('a project offers three statuses, three priorities and its members by account', async () => {
		const session = new FakeSession({ 'GET /projects/acme/shopfront/members/': MEMBERS });
		const members = [{ id: '1', name: 'Ada', login: 'ada@example.com', avatarUrl: 'https://avatars.example/ada' }, { id: '2', name: 'Bob', login: 'bob@example.com' }];
		assert.deepStrictEqual(await sentry.containerMeta(session, 'acme/shopfront'), { statuses: SENTRY_STATUSES, labels: [], members, priorities: SENTRY_PRIORITIES });
		assert.deepStrictEqual(SENTRY_STATUSES.map(item => [item.id, item.category]), [['unresolved', 'open'], ['resolved', 'done'], ['ignored', 'canceled']]);

		const refused = new FakeSession({ 'GET /projects/acme/shopfront/members/': () => { throw new VoltTicketError('auth', 'No'); } });
		assert.deepStrictEqual((await sentry.containerMeta(refused, 'acme/shopfront')).members, []);
		await assert.rejects(sentry.containerMeta(session, 'shopfront'), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('lists a project\'s unresolved issues by default', async () => {
		const session = new FakeSession({ [`GET ${ISSUES}`]: new Paged([ROW], '0:50:0', true) });
		const page = await sentry.issues(session, { connectionId: session.connectionId, containerId: 'acme/shopfront' });
		assert.deepStrictEqual(session.calls[0].query, { query: 'is:unresolved', project: 'shopfront', sort: 'date', limit: 50, cursor: undefined });
		assert.deepStrictEqual(page, {
			items: [{
				key: ticketKey(ref), ref, id: '4509876', connectionId: 'sentry:sentry.io', label: 'SHOPFRONT-3F', title: 'TypeError: cart is undefined', url: 'https://acme.sentry.io/issues/4509876/',
				state: 'open', stateName: 'Unresolved', status: SENTRY_STATUSES[0], priority: SENTRY_PRIORITIES[0],
				assignees: ['Bob'], assigneeUsers: [{ id: '2', name: 'Bob', login: 'bob@example.com' }], labels: [], labelItems: [],
				container: { id: 'acme/shopfront', name: 'Shopfront', key: 'shopfront' }, groupings: [], type: 'error',
				createdAt: Date.parse('2026-12-01T00:00:00Z'), updatedAt: Date.parse('2026-12-06T00:00:00Z'), commentCount: 2,
				raw: { projectId: '7', level: 'error', substatus: 'ongoing', count: '150', userCount: '12' },
			}],
			cursor: '0:50:0',
		});
	});

	test('turns each filter into Sentry\'s search', async () => {
		const session = new FakeSession({
			[`GET ${ISSUES}`]: [],
			'GET /organizations/acme/members/': (request: ITrackerRequest) => MEMBERS.filter(item => `user.id:${item.user?.id}` === request.query?.query),
		});
		const ask = async (query: Partial<IVoltTrackerIssueQuery>) => {
			session.calls.length = 0;
			await sentry.issues(session, { connectionId: session.connectionId, containerId: 'acme/shopfront', ...query });
			return session.calls.find(call => call.url === ISSUES)?.query;
		};
		assert.strictEqual((await ask({ states: ['done'] }))?.query, 'is:resolved');
		assert.strictEqual((await ask({ states: ['canceled'] }))?.query, 'is:archived');
		assert.strictEqual((await ask({ states: ['open', 'done'] }))?.query, '!is:archived');
		assert.strictEqual((await ask({ states: ['done', 'canceled'] }))?.query, '!is:unresolved');
		assert.strictEqual((await ask({ states: ['open', 'started', 'done', 'canceled'] }))?.query, '');
		assert.strictEqual((await ask({ assignee: 'me' }))?.query, 'is:unresolved assigned:me');
		assert.strictEqual((await ask({ assignee: 'none' }))?.query, 'is:unresolved assigned:none');
		assert.strictEqual((await ask({ assignee: { id: '1' } }))?.query, 'is:unresolved assigned:me');
		assert.strictEqual((await ask({ assignee: { id: '2' } }))?.query, 'is:unresolved assigned:bob@example.com');
		assert.strictEqual((await ask({ search: ' TypeError: "x"  is ' }))?.query, 'is:unresolved "TypeError: \\"x\\" is"');
		assert.strictEqual((await ask({ updatedSince: Date.parse('2026-12-05T10:00:00.500Z') }))?.query, 'is:unresolved lastSeen:>=2026-12-05T10:00:00Z');
		assert.strictEqual((await ask({ sort: 'created' }))?.sort, 'new');
		assert.strictEqual((await ask({ sort: 'priority' }))?.sort, 'recommended');
		assert.strictEqual((await ask({ cursor: '0:50:0' }))?.cursor, '0:50:0');
		assert.strictEqual((await ask({ limit: 500 }))?.limit, 100);

		// What Sentry has none of, and a person it does not know, match nothing: no search is sent.
		for (const query of [{ states: ['started'] }, { labels: ['bug'] }, { grouping: { kind: 'epic', id: 'e' } }, { assignee: { id: '99' } }] as Partial<IVoltTrackerIssueQuery>[]) {
			assert.strictEqual(await ask(query), undefined);
		}
		await assert.rejects(ask({ assignee: { id: 'team:4' } }), unsupported);
	});

	test('finds an issue by its short id, and searches the text when there is none', async () => {
		const session = new FakeSession({ 'GET /organizations/acme/shortids/SHOPFRONT-3F/': { shortId: 'SHOPFRONT-3F', group: ROW }, [`GET ${ISSUES}`]: [] });
		const find = async (project: string, search: string) => (await sentry.issues(session, { connectionId: session.connectionId, containerId: `acme/${project}`, search })).items.map(item => item.label);
		assert.deepStrictEqual(await find('shopfront', 'shopfront-3f'), ['SHOPFRONT-3F']);
		assert.deepStrictEqual(await find('api', 'shopfront-3f'), []);
		assert.deepStrictEqual(await find('shopfront', 'check-out'), []);
		assert.strictEqual(session.calls[session.calls.length - 1].query?.query, 'is:unresolved "check-out"');
	});

	test('orders a page by priority', async () => {
		const session = new FakeSession({ [`GET ${ISSUES}`]: [{ ...ROW, id: '1', priority: 'low' }, { ...ROW, id: '2', priority: null }, { ...ROW, id: '3', priority: 'high' }] });
		const page = await sentry.issues(session, { connectionId: session.connectionId, containerId: 'acme/shopfront', sort: 'priority' });
		assert.deepStrictEqual(page.items.map(item => item.id), ['3', '1', '2']);
	});

	test('with no project, lists what is assigned to the user across organizations, and pages each', async () => {
		const session = new FakeSession({
			'GET /organizations/': [organization('acme'), organization('beta'), organization('closed')],
			[`GET ${ISSUES}`]: (request: ITrackerRequest) => new Paged([request.query?.cursor ? { ...ROW, id: '3' } : ROW], '0:25:0', !request.query?.cursor),
			'GET /organizations/beta/issues/': [{ ...ROW, id: '2', permalink: '', lastSeen: '2026-12-07T00:00:00Z' }],
			'GET /organizations/closed/issues/': () => { throw new VoltTicketError('auth', 'Single sign-on needed'); },
		});
		const first = await sentry.issues(session, { connectionId: session.connectionId, limit: 60 });
		assert.deepStrictEqual(first.items.map(item => [item.ref.scope, item.id]), [['beta', '2'], ['acme', '4509876']]);
		assert.strictEqual(first.items[0].url, 'https://beta.sentry.io/issues/2/');
		assert.deepStrictEqual(session.calls[1].query, { query: 'is:unresolved assigned:me', project: undefined, sort: 'date', limit: 20, cursor: undefined });

		session.calls.length = 0;
		const second = await sentry.issues(session, { connectionId: session.connectionId, cursor: first.cursor });
		assert.deepStrictEqual([second.items.map(item => item.id), second.cursor, session.calls.map(call => call.url)], [['3'], undefined, [ISSUES]]);

		await assert.rejects(sentry.issues(session, { connectionId: session.connectionId, workspaceId: 'closed' }), err => voltTicketErrorCode(err) === 'auth');

		const many = new FakeSession({ 'GET /organizations/': Array.from({ length: 9 }, (_, index) => organization(`o${index}`)), ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`GET /organizations/o${index}/issues/`, []])) });
		await sentry.issues(many, { connectionId: many.connectionId });
		assert.strictEqual(many.calls.length, 1 + 5);
	});

	test('reads an issue in full: what failed, where, how often, and its comments oldest first', async () => {
		const issue = await sentry.issue(detailSession({ [`GET ${ISSUE}`]: { ...ROW, activity: [{ type: 'set_resolved', dateCreated: '2026-12-04T00:00:00Z', user: { name: 'Bob' } }, { type: 'note', dateCreated: '2026-12-03T00:00:00Z' }, { type: 'first_seen', dateCreated: '2026-12-01T00:00:00Z', user: null }] } }), ref);
		assert.strictEqual(issue.label, 'SHOPFRONT-3F');
		assert.strictEqual(issue.body, [
			'Culprit: checkout in total', 'Level: error', 'Events: 150', 'Users affected: 12', 'First seen: 2026-12-01T00:00:00Z', 'Last seen: 2026-12-06T00:00:00Z',
			'Release: shopfront@1.4.0', 'Environment: production', 'Platform: javascript', '',
			'TypeError: cart is undefined', 'Stack (the app\'s own frames, most recent call first):', '- src/cart.ts:12 in total', '- src/checkout.ts:40 in submit', '',
			'Caused by NetworkError: offline', 'Stack (the app\'s own frames, most recent call first):', '- src/api.ts:9 in load',
		].join('\n'));
		assert.deepStrictEqual(issue.comments, [{ author: 'Ada', at: Date.parse('2026-12-02T00:00:00Z'), body: 'First' }, { author: 'Bob', at: Date.parse('2026-12-03T00:00:00Z'), body: 'Second' }]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.transitions, SENTRY_STATUSES);
		assert.deepStrictEqual(issue.activity.map(item => [item.actor, item.text]), [['Sentry', 'first saw this'], ['Bob', 'resolved this']]);
	});

	test('maps each status', async () => {
		const seen = [];
		for (const status of ['unresolved', 'resolved', 'resolvedInNextRelease', 'ignored', 'reprocessing']) {
			const issue = await sentry.issue(detailSession({ [`GET ${ISSUE}`]: { ...ROW, status } }), ref);
			seen.push([issue.state, issue.stateName]);
		}
		assert.deepStrictEqual(seen, [['open', 'Unresolved'], ['done', 'Resolved'], ['done', 'Resolved'], ['canceled', 'Archived'], ['open', 'reprocessing']]);
	});

	test('reads an issue without an event, without an exception, and one far too long', async () => {
		const gone = new FakeSession({ [`GET ${ISSUE}`]: ROW, [`GET ${ISSUE}notes/`]: [] });
		const body = (await sentry.issue(gone, ref)).body;
		assert.ok(body.startsWith('TypeError: cart is undefined\n\nCulprit: ') && body.endsWith('there is no stack.'), body);
		await assert.rejects(sentry.issue(detailSession({ [`GET ${ISSUE}events/latest/`]: () => { throw new VoltTicketError('network', 'Down'); } }), ref), err => voltTicketErrorCode(err) === 'network');

		const message = { entries: [{ type: 'message', data: { formatted: 'Queue is full' } }, { type: 'threads', data: { values: [{ crashed: true, stacktrace: { frames: [{ module: 'app.worker', lineNo: 3, function: 'push', inApp: false }] } }] } }] };
		const plain = (await sentry.issue(detailSession({ [`GET ${ISSUE}events/latest/`]: message }), ref)).body;
		assert.ok(plain.includes('Queue is full\n\nStack (most recent call first):\n- app.worker:3 in push'), plain);

		const frames = Array.from({ length: 40 }, (_, index) => ({ filename: `${'x'.repeat(2_000)}${index}.ts`, lineNo: index, function: 'f', inApp: true }));
		const notes = Array.from({ length: 30 }, (_, index) => ({ user: { name: 'Ada' }, data: { text: 'y'.repeat(5_000) }, dateCreated: new Date(index * 1000).toISOString() }));
		const long = await sentry.issue(detailSession({
			[`GET ${ISSUE}`]: { ...ROW, numComments: 45 },
			[`GET ${ISSUE}events/latest/`]: { entries: [{ type: 'exception', data: { values: [{ type: 'E', value: 'v', stacktrace: { frames } }] } }] },
			[`GET ${ISSUE}notes/`]: notes,
		}), ref);
		assert.strictEqual(long.body.length, TICKET_BODY_CHARS);
		assert.deepStrictEqual([long.comments.length, long.comments[0].body.length, long.commentCount], [TICKET_COMMENTS, TICKET_COMMENT_CHARS, 45]);
		assert.strictEqual(long.comments[TICKET_COMMENTS - 1].at, 29_000);
	});

	test('writes a status, an assignee and a priority', async () => {
		const put = async (change: IVoltTrackerIssueChange) => {
			const session = detailSession({ [`PUT ${ISSUE}`]: {} });
			assert.strictEqual((await sentry.updateIssue(session, ref, change)).id, '4509876');
			return session.calls.find(call => call.method === 'PUT')?.body;
		};
		assert.deepStrictEqual(await put({ statusId: 'resolved' }), { status: 'resolved' });
		assert.deepStrictEqual(await put({ statusId: 'unresolved' }), { status: 'unresolved' });
		assert.deepStrictEqual(await put({ statusId: 'ignored' }), { status: 'ignored', substatus: 'archived_until_escalating' });
		assert.deepStrictEqual(await put({ assigneeIds: ['2'] }), { assignedTo: 'user:2' });
		assert.deepStrictEqual(await put({ assigneeIds: ['team:4'] }), { assignedTo: 'team:4' });
		assert.deepStrictEqual(await put({ assigneeIds: [] }), { assignedTo: '' });
		assert.deepStrictEqual(await put({ priorityId: 'low' }), { priority: 'low' });
		assert.strictEqual(await put({}), undefined);
	});

	test('refuses to write what an issue does not have, before sending anything', async () => {
		const session = detailSession({ [`PUT ${ISSUE}`]: {} });
		const changes: IVoltTrackerIssueChange[] = [
			{ title: 'x' }, { description: 'x' }, { addLabelIds: ['a'] }, { removeLabelIds: ['a'] }, { dueAt: 1 }, { dueAt: null },
			{ grouping: { kind: 'sprint', id: 's' } }, { priorityId: null }, { assigneeIds: ['1', '2'] },
		];
		for (const change of changes) {
			await assert.rejects(sentry.updateIssue(session, ref, { statusId: 'resolved', ...change }), unsupported, JSON.stringify(change));
		}
		await assert.rejects(sentry.updateIssue(session, ref, { statusId: 'started' }), err => voltTicketErrorCode(err) === 'failed');
		assert.deepStrictEqual(session.calls, []);
	});

	test('comments on and deletes an issue', async () => {
		const session = new FakeSession({ [`POST ${ISSUE}notes/`]: {}, [`DELETE ${ISSUE}`]: undefined });
		await sentry.addComment(session, ref, 'On it');
		await sentry.deleteIssue(session, ref);
		assert.deepStrictEqual(session.calls, [{ method: 'POST', url: `${ISSUE}notes/`, body: { text: 'On it' } }, { method: 'DELETE', url: ISSUE }]);
		await assert.rejects(sentry.deleteIssue(session, { ...ref, scope: undefined }), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('refuses what Sentry has no place for', async () => {
		const session = new FakeSession({});
		await assert.rejects(sentry.groupings(session, 'acme/shopfront', 'milestone'), unsupported);
		await assert.rejects(sentry.createIssue(session, 'acme/shopfront', { title: 'x' }), unsupported);
		await assert.rejects(sentry.linkIssues(session, ref, { ...ref, id: '2' }, 'blocks'), unsupported);
		await assert.rejects(sentry.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' }), err => unsupported(err) && /Comment its address/.test(String(err)));
		assert.deepStrictEqual(session.calls, []);
	});

	test('through the real session, the token is in the header and in no URL; a bad one fails with auth', async () => {
		const answers: Record<string, unknown> = {
			'/': { user: { id: '1', name: 'Ada' } }, '/organizations/': [organization('acme')], '/organizations/acme/projects/': [], '/projects/acme/shopfront/members/': MEMBERS,
			'/organizations/acme/members/': [MEMBERS[1]], [ISSUES]: [ROW], [ISSUE]: ROW, [`${ISSUE}events/latest/`]: EVENT, [`${ISSUE}notes/`]: NOTES,
		};
		const sent: { url: string; authorization: string | null }[] = [];
		let refuse = false;
		const session = createTrackerSession({
			connectionId: 'sentry:sentry.io', provider: 'sentry', host: 'sentry.io', apiBase: trackerApiBase('sentry', 'sentry.io'), logService: new NullLogService(),
			authorize: async () => ({ 'Authorization': `Bearer ${TOKEN}` }),
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				sent.push({ url, authorization: new Headers(init?.headers).get('authorization') });
				return refuse ? new Response('{"detail":"Invalid token"}', { status: 401 }) : new Response(JSON.stringify(answers[new URL(url).pathname.replace('/api/0', '')] ?? {}), { status: 200 });
			},
		});
		await sentry.account(session);
		await sentry.workspaces(session);
		await sentry.containers(session, 'acme', undefined);
		await sentry.containerMeta(session, 'acme/shopfront');
		await sentry.issues(session, { connectionId: session.connectionId });
		await sentry.issues(session, { connectionId: session.connectionId, containerId: 'acme/shopfront', assignee: { id: '2' }, search: 'cart' });
		await sentry.issue(session, ref);
		await sentry.updateIssue(session, ref, { statusId: 'resolved' });
		await sentry.addComment(session, ref, 'Hi');
		await sentry.deleteIssue(session, ref);
		assert.ok(sent.length >= 14, String(sent.length));
		assert.strictEqual(sent[0].url, 'https://sentry.io/api/0/');
		for (const { url, authorization } of sent) {
			assert.ok(url.startsWith('https://sentry.io/api/0/') && !url.includes(TOKEN), url);
			assert.strictEqual(authorization, `Bearer ${TOKEN}`);
		}
		refuse = true;
		await assert.rejects(sentry.account(session), err => voltTicketErrorCode(err) === 'auth' && !String(err).includes(TOKEN));
	});
});
