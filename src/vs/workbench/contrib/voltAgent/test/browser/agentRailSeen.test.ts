/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	countUnreadChats,
	countUnseenAutomationRuns,
	countUnseenPullRequests,
	IRailPullRequest,
	markPullRequestsSeen,
	pullRequestHasNews,
	railBadgeText,
	reviveRailPullRequestsSeen,
} from '../../browser/home/agentRailSeen.js';
import { inboxBadgeTone } from '../../browser/home/agentRailBadges.js';

function pr(extra: Partial<IRailPullRequest> = {}): IRailPullRequest {
	return { key: 'github.com/a/b#1', state: 'open', checks: { state: 'success', failing: [] }, comments: 0, ...extra };
}

suite('Volt Agent - rail seen', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the Inbox counts only what needs the user; finished chats are a dot, and never next to a count', () => {
		assert.strictEqual(inboxBadgeTone(2, 0), 'needs-you');
		assert.strictEqual(inboxBadgeTone(1, 5), 'needs-you');
		assert.strictEqual(inboxBadgeTone(0, 5), 'dot');
		assert.strictEqual(inboxBadgeTone(0, 0), undefined);
	});

	test('badge text caps at 9+', () => {
		assert.deepStrictEqual([0, 1, 9, 10, 250].map(railBadgeText), ['0', '1', '9', '9+', '9+']);
	});

	test('unread chats: marked unread or finished out of sight, never archived or subagent chats', () => {
		const chats = [
			{ id: 'a', unread: true },
			{ id: 'b' },
			{ id: 'c' },
			{ id: 'd', unread: true, archived: true },
			{ id: 'e', unread: true, subagent: { parent: 'a' } },
		];
		assert.strictEqual(countUnreadChats(chats, id => id === 'b'), 2);
		assert.strictEqual(countUnreadChats([], () => true), 0);
	});

	test('automation runs: finished after the page was last opened; skipped, stopped and running are not news', () => {
		const automations = [
			{ runs: [{ status: 'succeeded', finishedAt: 50 }, { status: 'failed', finishedAt: 150 }, { status: 'running' }] },
			{ runs: [{ status: 'succeeded', finishedAt: 200 }, { status: 'skipped', finishedAt: 300 }, { status: 'cancelled', finishedAt: 300 }] },
		];
		assert.strictEqual(countUnseenAutomationRuns(automations, 100), 2);
		assert.strictEqual(countUnseenAutomationRuns(automations, 200), 0);
		assert.strictEqual(countUnseenAutomationRuns(automations, 0), 3);
	});

	test('a pull request never seen is news only for what needs doing', () => {
		assert.strictEqual(pullRequestHasNews(pr({ comments: 4, reviewDecision: 'approved' }), undefined), false);
		assert.strictEqual(pullRequestHasNews(pr({ checks: { state: 'failure', failing: ['ci'] } }), undefined), true);
		assert.strictEqual(pullRequestHasNews(pr({ reviewDecision: 'changesRequested' }), undefined), true);
		assert.strictEqual(pullRequestHasNews(pr({ state: 'merged', reviewDecision: 'changesRequested' }), undefined), false);
	});

	test('a seen pull request is news when checks start failing, a review lands or comments grow', () => {
		const seen = markPullRequestsSeen([pr({ comments: 2 })]);
		const count = (next: IRailPullRequest) => countUnseenPullRequests([next], seen);
		assert.strictEqual(count(pr({ comments: 2 })), 0);
		assert.strictEqual(count(pr({ comments: 3 })), 1);
		assert.strictEqual(count(pr({ comments: 1 })), 0);
		assert.strictEqual(count(pr({ comments: 2, checks: { state: 'failure', failing: ['ci'] } })), 1);
		assert.strictEqual(count(pr({ comments: 2, checks: { state: 'pending', failing: [] } })), 0);
		assert.strictEqual(count(pr({ comments: 2, reviewDecision: 'approved' })), 1);
		assert.strictEqual(count(pr({ comments: 2, reviewDecision: 'reviewRequired' })), 0);
	});

	test('opening the page clears what was news, and failing checks that stay failing do not come back', () => {
		const failing = pr({ comments: 5, reviewDecision: 'changesRequested', checks: { state: 'failure', failing: ['ci'] } });
		assert.strictEqual(countUnseenPullRequests([failing], {}), 1);
		const seen = markPullRequestsSeen([failing, pr({ key: 'github.com/a/b#2', state: 'merged' })]);
		assert.deepStrictEqual(Object.keys(seen), ['github.com/a/b#1']);
		assert.strictEqual(countUnseenPullRequests([failing], seen), 0);
	});

	test('the seen record survives storage and drops what is malformed', () => {
		const seen = markPullRequestsSeen([pr({ comments: 2, reviewDecision: 'approved' })]);
		assert.deepStrictEqual(reviveRailPullRequestsSeen(JSON.stringify(seen)), seen);
		assert.deepStrictEqual(reviveRailPullRequestsSeen('{"a":{"c":"x"},"b":null,"c":{"c":1}}'), { c: { f: false, r: '', c: 1 } });
		assert.deepStrictEqual(reviveRailPullRequestsSeen('not json'), {});
		assert.deepStrictEqual(reviveRailPullRequestsSeen(undefined), {});
	});
});
