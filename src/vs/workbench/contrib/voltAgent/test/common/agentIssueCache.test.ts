/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerConnection, IVoltTrackerIssue, IVoltTrackerIssueDetail } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { ICachedIssueList, IIssueCache, packIssueCache, parseIssueCache } from '../../common/agentIssueCache.js';

const LINEAR: IVoltTrackerConnection = { id: 'linear:linear.app', provider: 'linear', host: 'linear.app', health: 'ok' } as IVoltTrackerConnection;

function issue(id: string, title = `Title of ${id}`): IVoltTrackerIssue {
	return {
		key: `linear:linear.app#${id}`, ref: { provider: 'linear', host: 'linear.app', id }, label: id, title, url: `https://linear.app/acme/issue/${id}`,
		state: 'open', stateName: 'Todo', assignees: [], labels: [], id, connectionId: LINEAR.id,
		status: { id: 'todo', name: 'Todo', category: 'open' }, assigneeUsers: [], labelItems: [], groupings: [],
	};
}

function list(at: number, issues: readonly IVoltTrackerIssue[], connectionId = LINEAR.id): ICachedIssueList {
	return { query: { connectionId, assignee: 'me', limit: at }, issues, cursor: 'next', at };
}

function cache(lists: readonly ICachedIssueList[], extra: Partial<IIssueCache> = {}): IIssueCache {
	return { connections: [LINEAR], lists, details: [], metas: [], ...extra };
}

suite('Agent issue cache', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('what is packed reads back the same, each list under its own query', () => {
		const lists = [list(2, [issue('A-1')]), list(1, [issue('A-2')])];
		assert.deepStrictEqual(parseIssueCache(packIssueCache(cache(lists))), cache(lists));
	});

	test('a long issue keeps its first screen and newest comments, and says it was cut; a short one is kept whole', () => {
		const detail = (id: string, body: string, comments: number): IVoltTrackerIssueDetail => ({
			...issue(id), body, comments: Array.from({ length: comments }, (_, index) => ({ author: 'Ana', at: index, body: `${index}`.padEnd(900, '.') })), commentCount: comments,
			pullRequests: [], children: [], transitions: [], activity: [],
		});
		const short = { detail: detail('A-1', 'Short', 0), at: 2 };
		const [kept, cut] = parseIssueCache(packIssueCache(cache([], { details: [short, { detail: detail('A-2', 'x'.repeat(20_000), 9), at: 1 }] }))).details;
		assert.deepStrictEqual(kept, short);
		assert.deepStrictEqual([cut.cut, cut.detail.body.length, cut.detail.comments.map(comment => comment.at), cut.detail.comments[0].body.length, cut.detail.commentCount], [true, 2_001, [4, 5, 6, 7, 8], 501, 9]);
	});

	test('all of it stays far from what profile storage would feel', () => {
		const lists = Array.from({ length: 30 }, (_, index) => list(index + 1, Array.from({ length: 100 }, (_item, id) => issue(`A-${id}`))));
		assert.ok(packIssueCache(cache(lists)).length < 151_000);
	});

	test('keeps the newest lists, and the first page of a long one without its cursor', () => {
		const lists = Array.from({ length: 30 }, (_, index) => list(index + 1, [issue(`A-${index}`)]));
		const read = parseIssueCache(packIssueCache(cache(lists)));
		assert.deepStrictEqual([read.lists.length, read.lists[0].at, read.lists[11].at], [12, 30, 19]);

		const long = parseIssueCache(packIssueCache(cache([list(1, Array.from({ length: 150 }, (_, index) => issue(`A-${index}`)))]))).lists[0];
		assert.strictEqual(long.issues.length, 50);
		assert.strictEqual(long.cursor, undefined, 'the cursor would skip the hundred that were cut');
	});

	test('stays within its size; one long list does not keep shorter ones out', () => {
		const text = packIssueCache(cache([list(2, [issue('A-1', 'x'.repeat(5_000))]), list(1, [issue('A-2')])]), 2_000);
		assert.ok(text.length < 2_100);
		assert.deepStrictEqual(parseIssueCache(text).lists.map(item => item.at), [1]);
	});

	test('drops what it cannot use: other versions, broken text, another connection, half an issue', () => {
		const nothing = cache([], { connections: [] });
		assert.deepStrictEqual(parseIssueCache(undefined), nothing);
		assert.deepStrictEqual(parseIssueCache('{"version":1,'), nothing);
		assert.deepStrictEqual(parseIssueCache('null'), nothing);
		assert.deepStrictEqual(parseIssueCache(packIssueCache(cache([])).replace('"version":1', '"version":0')), nothing);
		const half = { key: 'x', title: 'No status' } as IVoltTrackerIssue;
		assert.deepStrictEqual(parseIssueCache(packIssueCache(cache([list(1, [half]), list(2, [issue('A-1')], 'jira:gone'), list(3, [issue('A-2')])]))).lists.map(item => item.at), [3]);
	});
});
