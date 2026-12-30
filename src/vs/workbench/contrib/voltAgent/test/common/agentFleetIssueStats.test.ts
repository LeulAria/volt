/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { fleetGroupSummary, fleetIssueStats, hasOpenPullRequest, IFleetIssueFacts, isBugLabel, isFleetIssueListed, isFleetIssueMine, matchesFleetIssueChip, matchesFleetIssueFilters, NO_FLEET_ISSUE_FILTERS } from '../../common/agentFleetIssueStats.js';

suite('agentFleetIssueStats', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const DAY = 24 * 60 * 60 * 1000;
	const NOW = 100 * DAY;

	type Fake = IFleetIssueFacts & { readonly place?: string };
	const issue = (over: Partial<Fake> = {}): Fake => ({
		state: 'Open',
		assignees: [],
		labels: [],
		pullRequests: [],
		workflow: { stage: 'backlog', group: 'backlog' },
		...over,
	});
	const pr = (state: string, checks = 'none') => ({ snapshot: { state, checks: { state: checks } } });

	test('stats count issues, repositories and open pull requests', () => {
		const stats = fleetIssueStats([
			issue(),
			issue({ place: 'volt', workflow: { stage: 'agent', group: 'working' } }),
			issue({ place: 'volt', workflow: { stage: 'test', group: 'working' } }),
			issue({ place: 'docs', workflow: { stage: 'agent', group: 'needsYou' } }),
			issue({ place: 'docs', workflow: { stage: 'pr', group: 'inPr' }, pullRequests: [pr('open', 'success'), pr('open', 'failure'), pr('merged', 'success')] }),
			issue({ updatedAt: NOW - 2 * DAY, workflow: { stage: 'done', group: 'done' } }),
			issue({ updatedAt: NOW - 9 * DAY, workflow: { stage: 'done', group: 'done' } }),
			issue({ updatedAt: NOW - 20 * DAY, workflow: { stage: 'done', group: 'done' } }),
		], one => one.place, NOW);
		assert.deepStrictEqual(stats, { open: 5, openWithAgent: 4, needsYou: 1, working: 2, workingPlaces: 1, inReview: 2, checksPassing: 1, done: 1, doneBefore: 1 });
	});

	test('stats of nothing are zero', () => {
		assert.deepStrictEqual(fleetIssueStats([], () => undefined, NOW), { open: 0, openWithAgent: 0, needsYou: 0, working: 0, workingPlaces: 0, inReview: 0, checksPassing: 0, done: 0, doneBefore: 0 });
	});

	test('mine matches the account by id, login or name', () => {
		const assigned = issue({ assignees: ['Ada'], tracker: { assigneeUsers: [{ id: '1', name: 'Ada', login: 'ada' }] } });
		assert.deepStrictEqual([
			isFleetIssueMine(assigned, { login: 'ADA' }),
			isFleetIssueMine(assigned, { id: '1' }),
			isFleetIssueMine(assigned, { login: 'bob', name: 'Bob' }),
			isFleetIssueMine(issue({ assignees: ['ada'] }), { login: 'ada' }),
			isFleetIssueMine(assigned, undefined),
			isFleetIssueMine(issue(), {}),
		], [true, true, false, true, false, false]);
	});

	test('chips', () => {
		const working = issue({ workflow: { stage: 'agent', group: 'working' } });
		const waits = issue({ workflow: { stage: 'agent', group: 'needsYou' }, labels: ['bug'], pullRequests: [pr('draft')] });
		const chips = (one: Fake) => (['needsYou', 'working', 'noAgent', 'hasPr', 'bugs'] as const).filter(chip => matchesFleetIssueChip(one, chip, undefined));
		assert.deepStrictEqual([chips(issue()), chips(working), chips(waits)], [['noAgent'], ['working'], ['needsYou', 'hasPr', 'bugs']]);
	});

	test('a pull request without a snapshot counts as open', () => {
		assert.deepStrictEqual([
			hasOpenPullRequest(issue({ pullRequests: [{}] })),
			hasOpenPullRequest(issue({ pullRequests: [pr('merged'), pr('closed')] })),
		], [true, false]);
	});

	test('bug labels', () => {
		assert.deepStrictEqual(['bug', 'Bugs', 'type: bug', 'kind/defect', 'debugging', 'enhancement'].filter(isBugLabel), ['bug', 'Bugs', 'type: bug', 'kind/defect']);
	});

	test('filters: choices of one kind widen, kinds narrow', () => {
		const one = issue({ labels: ['bug'], assignees: ['Ada'], tracker: { assigneeUsers: [], priority: { id: '1', name: 'Urgent' } } });
		const where = { tracker: 'github', place: 'volt' };
		assert.deepStrictEqual([
			matchesFleetIssueFilters(one, where, NO_FLEET_ISSUE_FILTERS),
			matchesFleetIssueFilters(one, where, { ...NO_FLEET_ISSUE_FILTERS, trackers: ['linear', 'github'], labels: ['bug'] }),
			matchesFleetIssueFilters(one, where, { ...NO_FLEET_ISSUE_FILTERS, trackers: ['github'], places: ['docs'] }),
			matchesFleetIssueFilters(one, where, { ...NO_FLEET_ISSUE_FILTERS, assignees: [''] }),
			matchesFleetIssueFilters(issue(), {}, { ...NO_FLEET_ISSUE_FILTERS, assignees: [''] }),
			matchesFleetIssueFilters(one, where, { ...NO_FLEET_ISSUE_FILTERS, priorities: ['Urgent'] }),
			matchesFleetIssueFilters(issue(), {}, { ...NO_FLEET_ISSUE_FILTERS, priorities: ['Urgent'] }),
		], [true, true, false, false, true, true, false]);
	});

	test('done issues leave the list after a week', () => {
		const done = (days: number) => issue({ updatedAt: NOW - days * DAY, workflow: { stage: 'done', group: 'done' } });
		assert.deepStrictEqual([isFleetIssueListed(done(6), NOW), isFleetIssueListed(done(8), NOW), isFleetIssueListed(issue({ updatedAt: 0 }), NOW)], [true, false, true]);
	});

	test('group summary', () => {
		assert.deepStrictEqual(fleetGroupSummary([
			issue(),
			issue({ workflow: { stage: 'agent', group: 'working' } }),
			issue({ workflow: { stage: 'pr', group: 'inPr' } }),
			issue({ workflow: { stage: 'review', group: 'needsYou' } }),
		]), { total: 4, working: 1, needsYou: 1, inReview: 1, idle: 1 });
	});
});
