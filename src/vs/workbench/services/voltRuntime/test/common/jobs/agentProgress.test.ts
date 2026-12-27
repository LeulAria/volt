/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { applyProgress, IAgentProgress, isProgressDone, openProgressEntries, openProgressNote, openProgressOf, progressFraction, progressReply, progressStepState, restoreOpenProgress, setOpenProgress } from '../../../common/jobs/agentProgress.js';

function ok(value: IAgentProgress | { readonly error: string }): IAgentProgress {
	assert.ok(!('error' in value), 'error' in value ? value.error : '');
	return value as IAgentProgress;
}

suite('Volt agent progress', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('starts on the first stage', () => {
		const progress = ok(applyProgress(undefined, { title: 'Promo reel', steps: ['Study the clip', 'Render', 'Review'] }, 100));
		assert.strictEqual(progress.current, 0);
		assert.strictEqual(progress.title, 'Promo reel');
		assert.deepStrictEqual([0, 1, 2].map(index => progressStepState(progress, index)), ['current', 'pending', 'pending']);
		assert.ok(progressReply(progress).startsWith('Shown: stage 1 of 3, "Study the clip".'));
	});

	test('moves with `current` alone and keeps the list', () => {
		const first = ok(applyProgress(undefined, { steps: ['A', 'B', 'C'] }, 100));
		const second = ok(applyProgress(first, { current: 2, note: 'frame 240 of 900', percent: 40 }, 200));
		assert.deepStrictEqual(second.steps, ['A', 'B', 'C']);
		assert.strictEqual(second.current, 1);
		assert.strictEqual(second.startedAt, 100);
		assert.strictEqual(second.stepAt, 200);
		assert.strictEqual(second.percent, 0.4);
		assert.strictEqual(second.note, 'frame 240 of 900');
		assert.ok(Math.abs(progressFraction(second) - (1.4 / 3)) < 1e-9);
	});

	test('a note and percent last until the stage changes', () => {
		const first = ok(applyProgress(undefined, { steps: ['A', 'B'], note: 'warming up', percent: 0.5 }, 100));
		const same = ok(applyProgress(first, {}, 150));
		assert.strictEqual(same.note, 'warming up');
		assert.strictEqual(same.percent, 0.5);
		assert.strictEqual(same.stepAt, 100);
		const next = ok(applyProgress(same, { current: 2 }, 200));
		assert.strictEqual(next.note, undefined);
		assert.strictEqual(next.percent, undefined);
	});

	test('a stage keeps the time it took, added up when the agent comes back to it', () => {
		const first = ok(applyProgress(undefined, { steps: ['A', 'B', 'C'] }, 100));
		assert.strictEqual(first.took, undefined);
		const second = ok(applyProgress(first, { current: 2 }, 400));
		assert.deepStrictEqual(second.took, [300, null, null]);
		const noted = ok(applyProgress(second, { note: 'half way' }, 450));
		assert.deepStrictEqual(noted.took, [300, null, null]);
		const back = ok(applyProgress(noted, { current: 1 }, 500));
		assert.deepStrictEqual(back.took, [300, 100, null]);
		const done = ok(applyProgress(back, { done: true }, 700));
		assert.deepStrictEqual(done.took, [500, 100, null]);
		const again = ok(applyProgress(done, { steps: ['X', 'Y'] }, 800));
		assert.strictEqual(again.took, undefined);
	});

	test('done marks every stage', () => {
		const first = ok(applyProgress(undefined, { steps: ['A', 'B'] }, 100));
		const done = ok(applyProgress(first, { done: true }, 300));
		assert.ok(isProgressDone(done));
		assert.strictEqual(progressFraction(done), 1);
		assert.deepStrictEqual([0, 1].map(index => progressStepState(done, index)), ['done', 'done']);
		assert.strictEqual(progressReply(done), 'Shown as done (2 of 2).');
	});

	test('an open list is told to the next turn until it is done', () => {
		assert.strictEqual(openProgressNote(undefined), undefined);
		const open = ok(applyProgress(undefined, { title: 'App upgrade', steps: ['Train', 'Test', 'Ship'], current: 2, note: 'Paused' }, 100));
		const note = openProgressNote(open)!;
		assert.ok(note.includes('"App upgrade" in this chat: 1. Train; 2. Test; 3. Ship. It stands at stage 2 of 3 ("Paused").'), note);
		assert.ok(note.includes('`done: true`'), note);
		assert.strictEqual(openProgressNote(ok(applyProgress(open, { done: true }, 200))), undefined);
	});

	test('only an open list is kept for the next turn', () => {
		const open = ok(applyProgress(undefined, { steps: ['A', 'B'] }, 100));
		setOpenProgress('chat', open);
		assert.strictEqual(openProgressOf('chat'), open);
		assert.strictEqual(openProgressOf('other'), undefined);
		setOpenProgress('chat', ok(applyProgress(open, { done: true }, 200)));
		assert.strictEqual(openProgressOf('chat'), undefined);
		setOpenProgress('chat', open);
		setOpenProgress('chat', undefined);
		assert.strictEqual(openProgressOf('chat'), undefined);
	});

	test('the open lists survive a save and restore, and junk is skipped', () => {
		const open = ok(applyProgress(undefined, { steps: ['A', 'B'] }, 100));
		setOpenProgress('saved', open);
		const saved = JSON.parse(JSON.stringify(openProgressEntries()));
		setOpenProgress('saved', undefined);
		restoreOpenProgress([...saved, ['bad', { steps: 'nope' }], 'junk']);
		assert.deepStrictEqual(openProgressOf('saved'), JSON.parse(JSON.stringify(open)));
		assert.strictEqual(openProgressOf('bad'), undefined);
		restoreOpenProgress('not a list');
		setOpenProgress('saved', undefined);
	});

	test('a new list starts over; the same list again does not', () => {
		const first = ok(applyProgress(undefined, { steps: ['A', 'B'] }, 100));
		const moved = ok(applyProgress(first, { current: 2 }, 200));
		const same = ok(applyProgress(moved, { steps: ['A', 'B'] }, 250));
		assert.strictEqual(same.current, 1);
		assert.strictEqual(same.startedAt, 100);
		const fresh = ok(applyProgress(moved, { steps: ['X', 'Y', 'Z'] }, 300));
		assert.strictEqual(fresh.current, 0);
		assert.strictEqual(fresh.startedAt, 300);
	});

	test('reads stages given as objects and the current one by name', () => {
		const progress = ok(applyProgress(undefined, { steps: [{ label: 'Plan' }, { title: 'Build' }], current: 'build' }, 100));
		assert.deepStrictEqual(progress.steps, ['Plan', 'Build']);
		assert.strictEqual(progress.current, 1);
	});

	test('tells the agent what is missing', () => {
		assert.ok('error' in applyProgress(undefined, { current: 2 }, 100));
		assert.ok('error' in applyProgress(undefined, { steps: [] }, 100));
		const first = ok(applyProgress(undefined, { steps: ['A', 'B'] }, 100));
		assert.ok('error' in applyProgress(first, { current: 'nowhere' }, 100));
		assert.strictEqual(ok(applyProgress(first, { current: 9 }, 100)).current, 1);
	});
});
