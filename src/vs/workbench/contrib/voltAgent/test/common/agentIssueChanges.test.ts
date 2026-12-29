/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltTrackerIssue, IVoltTrackerStatus } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import {
	applyIssueChange, commonValue, IKnownIssueFields, inverseIssueChange, issueDropAction, matchIssueOption, mergeIssueChanges, mergeIssueOptions, offeredIssueStatus, PendingIssueChanges, startOfDay,
} from '../../common/agentIssueChanges.js';

const TODO: IVoltTrackerStatus = { id: 'todo', name: 'Todo', category: 'open' };
const DOING: IVoltTrackerStatus = { id: 'doing', name: 'In Progress', category: 'started' };
const REVIEW: IVoltTrackerStatus = { id: 'review', name: 'In Review', category: 'started' };
const DONE: IVoltTrackerStatus = { id: 'done', name: 'Done', category: 'done' };
const STATUSES = [TODO, DOING, REVIEW, DONE];
const ANA = { id: 'ana', name: 'Ana' };
const BO = { id: 'bo', name: 'Bo' };
const BUG = { id: 'bug', name: 'Bug' };
const UI = { id: 'ui', name: 'UI' };
const KNOWN: IKnownIssueFields = { statuses: STATUSES, members: [ANA, BO], labels: [BUG, UI], priorities: [{ id: 'high', name: 'High', rank: 1 }] };
const known = () => KNOWN;

function issue(extra: Partial<IVoltTrackerIssue> = {}): IVoltTrackerIssue {
	const status = extra.status ?? TODO;
	return {
		key: 'k', ref: { provider: 'linear', host: 'linear.app', id: 'A-1' }, label: 'A-1', title: 'Fix login', url: 'https://linear.app/acme/issue/A-1',
		state: status.category, stateName: status.name, assignees: [], labels: [], id: 'A-1', connectionId: 'linear:linear.app',
		status, assigneeUsers: [], labelItems: [], groupings: [], ...extra,
	};
}

suite('Agent issue changes', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('apply: status, assignee, priority and labels show with their names, and the issue given is left alone', () => {
		const before = issue({ labelItems: [UI], labels: ['UI'] });
		const after = applyIssueChange(before, { statusId: 'doing', assigneeIds: ['ana'], priorityId: 'high', addLabelIds: ['bug'], removeLabelIds: ['ui'] }, KNOWN);
		assert.deepStrictEqual(
			[after.status, after.state, after.stateName, after.assignees, after.assigneeUsers, after.priority?.name, after.labels, after.labelItems],
			[DOING, 'started', 'In Progress', ['Ana'], [ANA], 'High', ['Bug'], [BUG]]);
		assert.deepStrictEqual(before, issue({ labelItems: [UI], labels: ['UI'] }));
		assert.strictEqual(applyIssueChange(after, { priorityId: null }, KNOWN).priority, undefined);
		assert.strictEqual(applyIssueChange(before, { statusId: 'gone' }, KNOWN).status, TODO, 'a status nobody can name is not drawn as an id');
	});

	test('inverse: puts back exactly what the change replaced', () => {
		const before = issue({ assigneeUsers: [ANA], assignees: ['Ana'], labelItems: [UI], labels: ['UI'] });
		const change = { statusId: 'doing', assigneeIds: ['bo'], addLabelIds: ['bug', 'ui'], priorityId: 'high' };
		const inverse = inverseIssueChange(before, change);
		assert.deepStrictEqual(inverse, { statusId: 'todo', assigneeIds: ['ana'], removeLabelIds: ['bug'], priorityId: null });
		assert.deepStrictEqual(applyIssueChange(applyIssueChange(before, change, KNOWN), inverse!, KNOWN), before);
		assert.strictEqual(inverseIssueChange(before, { statusId: 'todo' }), undefined);
	});

	test('coalesce: changes waiting behind one under way become one, the last pick winning', () => {
		const pending = new PendingIssueChanges();
		const first = pending.add('k', { statusId: 'doing' }, 'user');
		assert.deepStrictEqual(pending.send('k', first.id), { statusId: 'doing' });
		const second = pending.add('k', { statusId: 'review', addLabelIds: ['bug'] }, 'user');
		const third = pending.add('k', { statusId: 'done', removeLabelIds: ['bug'] }, 'user');
		assert.deepStrictEqual([second.merged, third], [false, { id: second.id, merged: true }]);
		assert.strictEqual(pending.overlay(issue(), known).status, DONE);
		assert.deepStrictEqual(pending.send('k', second.id), { statusId: 'done', removeLabelIds: ['bug'] });
		assert.strictEqual(pending.add('k', { priorityId: 'high' }, 'user').merged, false, 'nothing joins a change already sent');
	});

	test('coalesce: an agent\'s change and the user\'s stay two, and so do moves in two groupings', () => {
		const pending = new PendingIssueChanges();
		pending.add('k', { statusId: 'doing' }, 'user');
		assert.strictEqual(pending.add('k', { statusId: 'done' }, 'agent').merged, false);
		assert.strictEqual(mergeIssueChanges({ grouping: { kind: 'cycle', id: 'c' } }, { grouping: { kind: 'project', id: 'p' } }), undefined);
	});

	test('reconcile: the tracker\'s answer takes over, with later changes still on top', () => {
		const pending = new PendingIssueChanges();
		const status = pending.add('k', { statusId: 'doing' }, 'user');
		pending.send('k', status.id);
		pending.add('k', { assigneeIds: ['bo'] }, 'user');
		// The tracker moved it on to review by a rule of its own.
		const answer = issue({ status: REVIEW });
		pending.settle('k', status.id, true);
		const shown = pending.overlay(answer, known);
		assert.deepStrictEqual([shown.status, shown.assignees], [REVIEW, ['Bo']]);
	});

	test('revert: a refused change takes back only itself', () => {
		const pending = new PendingIssueChanges();
		const base = issue();
		const status = pending.add('k', { statusId: 'done' }, 'user');
		pending.send('k', status.id);
		const labels = pending.add('k', { addLabelIds: ['bug'] }, 'user');
		pending.settle('k', status.id, false);
		assert.deepStrictEqual([pending.overlay(base, known).status, pending.overlay(base, known).labels], [TODO, ['Bug']]);
		pending.settle('k', labels.id, false);
		assert.strictEqual(pending.overlay(base, known), base);
		assert.strictEqual(pending.has('k'), false);
	});

	test('out of order: a read asked before a change was answered cannot undo it', () => {
		const pending = new PendingIssueChanges();
		const asked = pending.mark();
		const change = pending.add('k', { statusId: 'done' }, 'user');
		pending.send('k', change.id);
		pending.settle('k', change.id, true);
		assert.deepStrictEqual([pending.outdated('k', asked), pending.outdated('k', pending.mark()), pending.outdated('other', asked)], [true, false, false]);

		const before = pending.mark();
		const refused = pending.add('other', { statusId: 'done' }, 'user');
		pending.settle('other', refused.id, false);
		assert.strictEqual(pending.outdated('other', before), false, 'a refusal changes nothing in the tracker');
	});

	test('two issues do not wait for each other', () => {
		const pending = new PendingIssueChanges();
		const other = issue({ key: 'k2' });
		pending.add('k', { statusId: 'done' }, 'user');
		const shown = pending.overlayAll([issue(), other], known);
		assert.deepStrictEqual([shown[0].status, shown[1]], [DONE, other]);
		assert.strictEqual(shown[1], other);
	});

	test('one pick over issues of several teams: same id, then name, then kind; else left as it is', () => {
		const theirs = [{ id: 'x1', name: 'in progress', category: 'started' }, { id: 'x2', name: 'Closed', category: 'done' }];
		assert.strictEqual(matchIssueOption(theirs, DOING)?.id, 'x1');
		assert.strictEqual(matchIssueOption(theirs, DONE)?.id, 'x2');
		assert.strictEqual(matchIssueOption(theirs, ANA), undefined);
		assert.deepStrictEqual(mergeIssueOptions([STATUSES, theirs]).map(option => option.id), ['todo', 'doing', 'review', 'done', 'x2'], 'one menu entry per name');
		assert.strictEqual(commonValue([1, 1], value => value), 1);
		assert.strictEqual(commonValue([1, 2], value => value), undefined);
	});

	test('a finished chat offers review, a merged pull request offers done, and a working chat offers nothing', () => {
		const chat = (state: string, started = true) => ({ state, started });
		assert.strictEqual(offeredIssueStatus(DOING, [chat('done'), chat('draft', false)], false, STATUSES), REVIEW);
		assert.strictEqual(offeredIssueStatus(REVIEW, [chat('done')], true, STATUSES), DONE);
		assert.strictEqual(offeredIssueStatus(DOING, [chat('done'), chat('working')], false, STATUSES), undefined);
		assert.strictEqual(offeredIssueStatus(DOING, [chat('needsAttention')], false, STATUSES), undefined);
		assert.strictEqual(offeredIssueStatus(REVIEW, [chat('done')], false, STATUSES), undefined, 'already there');
		assert.strictEqual(offeredIssueStatus(DONE, [chat('done')], true, STATUSES), undefined);
		assert.strictEqual(offeredIssueStatus(DOING, [], false, STATUSES), undefined);
		assert.strictEqual(offeredIssueStatus(DOING, [chat('done')], false, [TODO, DOING, DONE]), undefined, 'no review status, no offer');
	});

	test('drops land only where a user can decide', () => {
		assert.deepStrictEqual(
			[issueDropAction('backlog', 'working'), issueDropAction('review', 'done'), issueDropAction('done', 'backlog'), issueDropAction('backlog', 'needsYou'), issueDropAction('done', 'done')],
			['start', 'complete', 'reopen', undefined, undefined]);
	});

	test('a "done since" bound is the same all day', () => {
		const morning = new Date(2026, 5, 3, 8, 15).getTime();
		const evening = new Date(2026, 5, 3, 23, 59).getTime();
		assert.strictEqual(startOfDay(morning), startOfDay(evening));
		assert.strictEqual(startOfDay(morning), new Date(2026, 5, 3).getTime());
	});
});
