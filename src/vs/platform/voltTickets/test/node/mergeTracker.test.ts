/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isTicketRef, IVoltTicketRef, ticketKey, VoltTicketError, voltTicketErrorCode } from '../../common/voltTickets.js';
import { trackerConnectionId } from '../../common/voltTrackers.js';
import { MERGE_PRIORITIES, MERGE_STATUSES, MergeTracker } from '../../node/trackers/mergeTracker.js';
import { ITrackerRequest, ITrackerResponse, ITrackerSession } from '../../node/trackers/trackerAdapter.js';

type Answer = unknown | ((request: ITrackerRequest) => unknown);

const ACCOUNT = 'acc-1111';

/** Answers a request by `METHOD path` with canned JSON, and keeps what was sent. */
class FakeMerge implements ITrackerSession {
	readonly connectionId = `merge:api.merge.dev/${ACCOUNT}`;
	readonly host = 'api.merge.dev';
	readonly apiBase = 'https://api.merge.dev/api/ticketing/v1';
	readonly calls: ITrackerRequest[] = [];

	readonly account: { id: string; name: string; email?: string } | undefined;

	/** `null`: the account is not known yet (a default parameter would swallow `undefined`). */
	constructor(private readonly answers: Record<string, Answer>, account: { id: string; name: string; email?: string } | null = { id: ACCOUNT, name: 'Asana (Acme)', email: 'ada@acme.dev' }) {
		this.account = account ?? undefined;
	}

	async request<T = unknown>(request: ITrackerRequest): Promise<ITrackerResponse<T>> {
		this.calls.push(request);
		const key = `${request.method ?? 'GET'} ${request.url}`;
		if (!(key in this.answers)) {
			throw new VoltTicketError('notFound', `No canned answer for ${key}`);
		}
		const answer = this.answers[key];
		return { status: 200, headers: {}, data: (typeof answer === 'function' ? answer(request) : answer) as T };
	}

	async graphql<T = unknown>(): Promise<T> {
		throw new Error('Merge has no GraphQL');
	}

	sent(method: string, url?: string): ITrackerRequest[] {
		return this.calls.filter(call => (call.method ?? 'GET') === method && (url === undefined || call.url === url));
	}
}

const page = (results: unknown[], next: string | null = null) => ({ next, previous: null, results });

const ada = { id: 'u-ada', remote_id: '11', name: 'Ada Lovelace', email_address: 'Ada@Acme.dev', is_active: true, avatar: 'https://img/ada.png' };
const bob = { id: 'u-bob', remote_id: '12', name: 'Bob', email_address: 'bob@acme.dev', is_active: true, avatar: null };
const gone = { id: 'u-gone', name: 'Gone', email_address: 'gone@acme.dev', is_active: false };
const web = { id: 'c-web', remote_id: '900', name: 'Web', description: 'The site', collection_type: 'PROJECT', parent_collection: null };
const api = { id: 'c-api', remote_id: '901', name: 'API', collection_type: 'LIST', parent_collection: 'c-web' };
const bug = { id: 'tag-bug', remote_id: '5', name: 'Bug' };

function ticket(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: 'tttt1111-aaaa-bbbb-cccc-000000000001', remote_id: '4521', name: 'Fix the login', description: 'It fails on Safari.',
		status: 'IN_PROGRESS', priority: 'HIGH', ticket_type: 'Bug', ticket_url: 'https://app.asana.com/0/900/4521',
		assignees: [ada], collections: [web], tags: [bug], creator: 'u-bob', parent_ticket: null,
		due_date: '2026-12-24T00:00:00Z', remote_created_at: '2026-12-01T10:00:00Z', remote_updated_at: '2026-12-02T10:00:00Z',
		created_at: '2026-12-01T11:00:00Z', modified_at: '2026-12-03T10:00:00Z', remote_was_deleted: false,
		...overrides,
	};
}

const TICKET_ID = 'tttt1111-aaaa-bbbb-cccc-000000000001';
const ref: IVoltTicketRef = { provider: 'merge', host: 'api.merge.dev', scope: ACCOUNT, id: TICKET_ID };

const NAMES = { 'GET /users': page([ada, bob, gone]), 'GET /collections': page([web, api]) };

suite('Volt trackers: Merge', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const tracker = new MergeTracker();

	test('a Merge ref needs its linked account, which is part of its key and its connection', () => {
		assert.ok(isTicketRef(ref));
		assert.ok(!isTicketRef({ provider: 'merge', host: 'api.merge.dev', id: TICKET_ID }));
		assert.strictEqual(ticketKey(ref), `merge:api.merge.dev/${ACCOUNT}#${TICKET_ID}`);
		assert.strictEqual(trackerConnectionId('merge', 'api.merge.dev', ACCOUNT), `merge:api.merge.dev/${ACCOUNT}`);
		assert.strictEqual(trackerConnectionId('linear', 'linear.app', 'acme'), 'linear:linear.app');
	});

	test('the account is the linked account: its integration, organization and end user', async () => {
		const session = new FakeMerge({ 'GET /account-details': { id: ACCOUNT, integration: 'Asana', integration_slug: 'asana', end_user_organization_name: 'Acme', end_user_email_address: 'ada@acme.dev', status: 'COMPLETE' } }, null);
		assert.deepStrictEqual(await tracker.account(session), { id: ACCOUNT, name: 'Asana (Acme)', login: 'asana', email: 'ada@acme.dev' });
		await assert.rejects(tracker.account(new FakeMerge({ 'GET /account-details': {} }, null)), err => voltTicketErrorCode(err) === 'failed');
		assert.deepStrictEqual(await tracker.workspaces(new FakeMerge({})), [{ id: ACCOUNT, name: 'Asana (Acme)' }]);
	});

	test('collections are the containers, paged by Merge\'s cursor', async () => {
		const session = new FakeMerge({ 'GET /collections': page([web, api, { id: 'c-old', name: 'Old', remote_was_deleted: true }], 'cur-2') });
		const first = await tracker.containers(session, undefined, undefined);
		assert.deepStrictEqual(first.items.map(item => [item.id, item.name, item.workspaceId]), [['c-web', 'Web', ACCOUNT], ['c-api', 'API', ACCOUNT]]);
		assert.strictEqual(first.items[0].description, 'The site');
		assert.deepStrictEqual(first.items[1].raw, { collectionType: 'LIST', parent: 'c-web', remoteId: '901' });
		assert.deepStrictEqual(first.items[0].groupingKinds, []);
		assert.strictEqual(first.cursor, 'cur-2');
		await tracker.containers(session, undefined, 'cur-2');
		assert.deepStrictEqual(session.calls.map(call => call.query), [{ page_size: 100, cursor: undefined }, { page_size: 100, cursor: 'cur-2' }]);
		await assert.rejects(tracker.groupings(session, 'c-web', 'sprint'), err => voltTicketErrorCode(err) === 'unsupported');
	});

	test('a collection\'s choices: the four statuses, the four priorities, active users and tags', async () => {
		const session = new FakeMerge({ ...NAMES, 'GET /tags': page([bug, { id: 'tag-ui', name: 'UI' }]) });
		const meta = await tracker.containerMeta(session, 'c-web');
		assert.deepStrictEqual(meta.statuses.map(item => [item.id, item.category]), [['OPEN', 'open'], ['IN_PROGRESS', 'started'], ['ON_HOLD', 'started'], ['CLOSED', 'done']]);
		assert.deepStrictEqual(meta.priorities.map(item => [item.id, item.rank]), [['URGENT', 0], ['HIGH', 1], ['NORMAL', 2], ['LOW', 3]]);
		assert.deepStrictEqual(meta.members, [{ id: 'u-ada', name: 'Ada Lovelace', login: 'Ada@Acme.dev', avatarUrl: 'https://img/ada.png' }, { id: 'u-bob', name: 'Bob', login: 'bob@acme.dev' }]);
		assert.deepStrictEqual(meta.labels, [{ id: 'tag-bug', name: 'Bug' }, { id: 'tag-ui', name: 'UI' }]);
		assert.strictEqual(MERGE_STATUSES.length, 4);
		assert.strictEqual(MERGE_PRIORITIES.length, 4);
	});

	test('a ticket becomes an issue: status, priority, people, tags, collection and its own URL', async () => {
		const session = new FakeMerge({ ...NAMES, 'GET /tickets': page([ticket()]) });
		const { items } = await tracker.issues(session, { connectionId: session.connectionId, containerId: 'c-web' });
		const issue = items[0];
		assert.deepStrictEqual(issue.ref, ref);
		assert.strictEqual(issue.key, ticketKey(ref));
		assert.strictEqual(issue.connectionId, session.connectionId);
		assert.strictEqual(issue.label, '#4521');
		assert.strictEqual(issue.url, 'https://app.asana.com/0/900/4521');
		assert.deepStrictEqual([issue.state, issue.stateName, issue.status.id], ['started', 'In Progress', 'IN_PROGRESS']);
		assert.deepStrictEqual(issue.priority, { id: 'HIGH', name: 'High', rank: 1 });
		assert.deepStrictEqual(issue.assignees, ['Ada Lovelace']);
		assert.deepStrictEqual(issue.labels, ['Bug']);
		assert.deepStrictEqual(issue.container, { id: 'c-web', name: 'Web' });
		assert.strictEqual(issue.type, 'Bug');
		assert.strictEqual(issue.dueAt, Date.parse('2026-12-24T00:00:00Z'));
		assert.strictEqual(issue.createdAt, Date.parse('2026-12-01T10:00:00Z'));
		assert.strictEqual(issue.updatedAt, Date.parse('2026-12-02T10:00:00Z'));
	});

	test('relations that come as ids are named from the account\'s users and collections; odd fields are tolerated', async () => {
		const bare = ticket({
			id: 'tttt2222-aaaa', remote_id: null, ticket_number: 'SUP-7', status: 'Waiting on customer', priority: null, ticket_url: null,
			assignees: ['u-bob', 'u-unknown'], collections: ['c-api'], tags: ['Billing'], parent_ticket: 'pppp9999-aaaa', remote_updated_at: null, remote_created_at: null,
		});
		const session = new FakeMerge({ ...NAMES, 'GET /tickets': page([bare, ticket({ id: 'tttt3333-aaaa', remote_was_deleted: true }), ticket({ id: 'tttt4444-bbbb', remote_id: null })]) });
		const { items } = await tracker.issues(session, { connectionId: session.connectionId, containerId: 'c-api', sort: 'created' });
		assert.deepStrictEqual(items.map(item => item.label), ['SUP-7', 'tttt4444']);
		const issue = items[0];
		assert.deepStrictEqual(issue.assignees, ['Bob', 'u-unknown']);
		assert.deepStrictEqual(issue.container, { id: 'c-api', name: 'API' });
		assert.deepStrictEqual(issue.labelItems, [{ id: 'Billing', name: 'Billing' }]);
		// A status outside Merge's four is the tracker's own word, counted as open.
		assert.deepStrictEqual(issue.status, { id: 'Waiting on customer', name: 'Waiting on customer', category: 'open' });
		assert.strictEqual(issue.priority, undefined);
		assert.strictEqual(issue.url, 'https://app.merge.dev');
		assert.deepStrictEqual(issue.parent, { label: 'pppp9999', title: '', ref: { ...ref, id: 'pppp9999-aaaa' } });
		assert.strictEqual(issue.updatedAt, Date.parse('2026-12-03T10:00:00Z'));
	});

	test('listing filters by collection, assignee and change time on Merge, and by state, tags and text here', async () => {
		const tickets = [
			ticket(),
			ticket({ id: 't-open', remote_id: '2', name: 'Write docs', status: 'OPEN', priority: 'LOW', tags: [], remote_updated_at: '2026-12-05T10:00:00Z' }),
			ticket({ id: 't-hold', remote_id: '3', name: 'Blocked thing', status: 'ON_HOLD', priority: 'URGENT', tags: [bug], remote_updated_at: '2026-12-04T10:00:00Z' }),
			ticket({ id: 't-done', remote_id: '4', name: 'Shipped', status: 'CLOSED' }),
		];
		const session = new FakeMerge({ ...NAMES, 'GET /tickets': page(tickets, 'cur-2') });
		const connectionId = session.connectionId;

		const open = await tracker.issues(session, { connectionId, containerId: 'c-web', updatedSince: Date.parse('2026-12-01T00:00:00Z'), limit: 500 });
		assert.deepStrictEqual(open.items.map(item => item.id), ['t-open', 't-hold', TICKET_ID]);
		assert.strictEqual(open.cursor, 'cur-2');
		assert.deepStrictEqual(session.sent('GET', '/tickets')[0].query, {
			page_size: 100, cursor: undefined, expand: 'assignees,collections,tags', collection_ids: 'c-web', assignee_ids: undefined, status: undefined, modified_after: '2026-12-01T00:00:00.000Z',
		});

		const closed = await tracker.issues(session, { connectionId, containerId: 'c-web', states: ['done'], cursor: 'cur-2' });
		assert.deepStrictEqual(closed.items.map(item => item.id), ['t-done']);
		const sent = session.sent('GET', '/tickets')[1].query!;
		assert.deepStrictEqual([sent.status, sent.cursor, sent.page_size], ['CLOSED', 'cur-2', 50]);

		const urgent = await tracker.issues(session, { connectionId, containerId: 'c-web', sort: 'priority' });
		assert.deepStrictEqual(urgent.items.map(item => item.priority?.id), ['URGENT', 'HIGH', 'LOW']);
		const tagged = await tracker.issues(session, { connectionId, containerId: 'c-web', labels: ['bug'], search: 'blocked' });
		assert.deepStrictEqual(tagged.items.map(item => item.id), ['t-hold']);
		const byUser = await tracker.issues(session, { connectionId, containerId: 'c-web', assignee: { id: 'u-bob' } });
		assert.strictEqual(session.sent('GET', '/tickets')[4].query!.assignee_ids, 'u-bob');
		assert.strictEqual(byUser.items.length, 3);
		assert.deepStrictEqual((await tracker.issues(session, { connectionId, containerId: 'c-web', grouping: { kind: 'sprint', id: 's1' } })).items, []);
	});

	test('"assigned to me" is the linked account\'s end user found by email, else every open ticket', async () => {
		const session = new FakeMerge({ ...NAMES, 'GET /tickets': page([ticket()]) });
		await tracker.issues(session, { connectionId: session.connectionId });
		assert.strictEqual(session.sent('GET', '/tickets')[0].query!.assignee_ids, 'u-ada');
		assert.strictEqual(session.sent('GET', '/tickets')[0].query!.collection_ids, undefined);

		// The account is not known yet: account-details says who linked it.
		const asked = new FakeMerge({ ...NAMES, 'GET /tickets': page([ticket()]), 'GET /account-details': { id: ACCOUNT, integration: 'Asana', end_user_email_address: 'bob@acme.dev' } }, null);
		await tracker.issues(asked, { connectionId: asked.connectionId, assignee: 'me' });
		assert.strictEqual(asked.sent('GET', '/tickets')[0].query!.assignee_ids, 'u-bob');

		const stranger = new FakeMerge({ ...NAMES, 'GET /tickets': page([ticket()]) }, { id: ACCOUNT, name: 'Asana', email: 'nobody@acme.dev' });
		const all = await tracker.issues(stranger, { connectionId: stranger.connectionId });
		assert.strictEqual(stranger.sent('GET', '/tickets')[0].query!.assignee_ids, undefined);
		assert.strictEqual(all.items.length, 1);
	});

	test('an issue in full: description, author, comments oldest first, the four statuses to move to', async () => {
		const session = new FakeMerge({
			...NAMES,
			[`GET /tickets/${TICKET_ID}`]: ticket(),
			'GET /comments': page([
				{ id: 'cm-2', user: 'u-ada', body: 'On it', remote_created_at: '2026-12-02T09:00:00Z' },
				{ id: 'cm-1', user: { id: 'u-x', name: 'Grace' }, body: '', html_body: '<p>Seen on iOS too</p>', remote_created_at: '2026-12-01T09:00:00Z' },
				{ id: 'cm-3', user: null, body: '   '.trim(), remote_created_at: '2026-12-03T09:00:00Z' },
			]),
		});
		const issue = await tracker.issue(session, ref);
		assert.strictEqual(issue.body, 'It fails on Safari.');
		assert.strictEqual(issue.author, 'Bob');
		assert.deepStrictEqual(issue.comments, [
			{ author: 'Grace', at: Date.parse('2026-12-01T09:00:00Z'), body: '<p>Seen on iOS too</p>' },
			{ author: 'Ada Lovelace', at: Date.parse('2026-12-02T09:00:00Z'), body: 'On it' },
		]);
		assert.strictEqual(issue.commentCount, 2);
		assert.deepStrictEqual(issue.transitions.map(item => item.id), ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'CLOSED']);
		assert.deepStrictEqual([issue.pullRequests, issue.children, issue.activity], [[], [], []]);
		assert.deepStrictEqual(session.sent('GET', `/tickets/${TICKET_ID}`)[0].query, { expand: 'assignees,collections,tags' });
		assert.deepStrictEqual(session.sent('GET', '/comments')[0].query, { ticket_id: TICKET_ID, page_size: 100 });

		const missing = new FakeMerge({ ...NAMES, [`GET /tickets/${TICKET_ID}`]: {}, 'GET /comments': page([]) });
		await assert.rejects(tracker.issue(missing, ref), err => voltTicketErrorCode(err) === 'notFound');
	});

	test('writes go as { model }: update, comment, create; tags and groupings are refused', async () => {
		const session = new FakeMerge({
			...NAMES,
			[`GET /tickets/${TICKET_ID}`]: ticket(), 'GET /comments': page([]),
			[`PATCH /tickets/${TICKET_ID}`]: { model: ticket() }, 'POST /comments': { model: { id: 'cm-9' } }, 'POST /tickets': { model: { id: TICKET_ID }, warnings: [], errors: [] },
		});
		await tracker.updateIssue(session, ref, { title: 'New title', description: 'New text', statusId: 'ON_HOLD', assigneeIds: ['u-bob'], priorityId: null, dueAt: Date.parse('2026-12-31T00:00:00Z') });
		assert.deepStrictEqual(session.sent('PATCH')[0].body, { model: { name: 'New title', description: 'New text', status: 'ON_HOLD', assignees: ['u-bob'], priority: null, due_date: '2026-12-31T00:00:00.000Z' } });
		await tracker.updateIssue(session, ref, {});
		assert.strictEqual(session.sent('PATCH').length, 1);
		await assert.rejects(tracker.updateIssue(session, ref, { addLabelIds: ['tag-bug'] }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.updateIssue(session, ref, { grouping: { kind: 'sprint', id: 's1' } }), err => voltTicketErrorCode(err) === 'unsupported');

		await tracker.addComment(session, ref, 'Opened a PR.');
		assert.deepStrictEqual(session.sent('POST', '/comments')[0].body, { model: { ticket: TICKET_ID, body: 'Opened a PR.' } });

		const created = await tracker.createIssue(session, 'c-web', { title: 'Fix the login', description: 'Body', statusId: 'OPEN', assigneeIds: ['u-ada'], priorityId: 'HIGH' });
		assert.deepStrictEqual(session.sent('POST', '/tickets')[0].body, { model: { name: 'Fix the login', description: 'Body', collections: ['c-web'], assignees: ['u-ada'], status: 'OPEN', priority: 'HIGH' } });
		assert.deepStrictEqual(created.ref, ref);
		await assert.rejects(tracker.createIssue(session, 'c-web', { title: 'x', labelIds: ['tag-bug'] }), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.createIssue(new FakeMerge({ 'POST /tickets': { model: {} } }), 'c-web', { title: 'x' }), err => voltTicketErrorCode(err) === 'failed');
	});

	test('deleting closes the ticket; pull requests and relations are not Merge\'s to hold', async () => {
		const session = new FakeMerge({ [`PATCH /tickets/${TICKET_ID}`]: {} });
		await tracker.deleteIssue(session, ref);
		assert.deepStrictEqual(session.sent('PATCH')[0].body, { model: { status: 'CLOSED' } });
		assert.strictEqual(session.sent('DELETE').length, 0);
		await assert.rejects(tracker.linkIssues(session, ref, { ...ref, id: 'other' }, 'blocks'), err => voltTicketErrorCode(err) === 'unsupported');
		await assert.rejects(tracker.linkPullRequest(session, ref, { url: 'https://github.com/acme/app/pull/1' }), err => voltTicketErrorCode(err) === 'unsupported');
		assert.strictEqual(session.calls.length, 1);
	});
});
