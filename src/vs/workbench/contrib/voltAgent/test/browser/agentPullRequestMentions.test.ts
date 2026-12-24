/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { filterPullRequests, IAgentMentionPullRequest, mentionTokenBefore, mergePullRequestLists, pullRequestMentionText, pullRequestOpenTarget } from '../../browser/composer/agentPullRequestMentions.js';

const repo = { host: 'github.com', owner: 'acme', name: 'shop' };

function pr(number: number, title: string): IAgentMentionPullRequest {
	return { repo, number, url: `https://github.com/acme/shop/pull/${number}`, title, state: 'open' };
}

suite('Agent pull request mentions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('# opens only at the start of a word', () => {
		assert.deepStrictEqual(mentionTokenBefore('#'), { trigger: '#', query: '', length: 1 });
		assert.deepStrictEqual(mentionTokenBefore('see #453'), { trigger: '#', query: '453', length: 4 });
		assert.deepStrictEqual(mentionTokenBefore('line\t#fix'), { trigger: '#', query: 'fix', length: 4 });
		assert.strictEqual(mentionTokenBefore('C#'), undefined);
		assert.strictEqual(mentionTokenBefore('https://x.dev/page#anchor'), undefined);
		assert.strictEqual(mentionTokenBefore('see #453 '), undefined);
		// A heading closes the menu at its space.
		assert.strictEqual(mentionTokenBefore('# Title'), undefined);
	});

	test('@ keeps working, with # inside its query', () => {
		assert.deepStrictEqual(mentionTokenBefore('look at @src'), { trigger: '@', query: 'src', length: 4 });
		assert.deepStrictEqual(mentionTokenBefore('@a#b'), { trigger: '@', query: 'a#b', length: 4 });
		assert.strictEqual(mentionTokenBefore('me@host'), undefined);
	});

	test('prompt text names the number, title and link', () => {
		assert.strictEqual(pullRequestMentionText(pr(45302, 'Fix the\nlogin redirect ')), '#45302 "Fix the login redirect" (https://github.com/acme/shop/pull/45302)');
		assert.strictEqual(pullRequestMentionText({ number: 7, url: 'https://github.com/acme/shop/pull/7', title: '' }), '#7 (https://github.com/acme/shop/pull/7)');
		assert.strictEqual(pullRequestMentionText({ number: 7, url: '', title: '' }), '#7');
	});

	test('filters by number prefix, then fuzzy title', () => {
		const items = [pr(45302, 'Add checkout'), pr(4512, 'Speed up 45 tests'), pr(99, 'Fix cart totals')];
		assert.deepStrictEqual(filterPullRequests(items, '').map(item => item.pr.number), [45302, 4512, 99]);
		assert.deepStrictEqual(filterPullRequests(items, '45').map(item => item.pr.number), [45302, 4512]);
		assert.deepStrictEqual(filterPullRequests(items, 'cart').map(item => item.pr.number), [99]);
		assert.ok(filterPullRequests(items, 'cart')[0].titleMatches?.length);
		assert.deepStrictEqual(filterPullRequests(items, '', 2).map(item => item.pr.number), [45302, 4512]);
		assert.deepStrictEqual(filterPullRequests(items, 'zzz'), []);
	});

	test('linked pull requests come first, each once', () => {
		const linked = [{ ...pr(12, ''), state: undefined }];
		const merged = mergePullRequestLists(linked, [pr(30, 'Newer'), pr(12, 'Linked one')]);
		assert.deepStrictEqual(merged.map(item => [item.number, item.title]), [[12, 'Linked one'], [30, 'Newer']]);
	});

	test('opening targets the repository and number, else the URL', () => {
		assert.deepStrictEqual(pullRequestOpenTarget({ value: 'ignored', pullRequest: pr(5, 'x') }), { host: 'github.com', owner: 'acme', name: 'shop', number: 5 });
		assert.strictEqual(pullRequestOpenTarget({ value: 'https://github.com/acme/shop/pull/5' }), 'https://github.com/acme/shop/pull/5');
		assert.strictEqual(pullRequestOpenTarget({}), undefined);
	});
});
