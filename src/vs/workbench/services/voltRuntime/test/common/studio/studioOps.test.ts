/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IStudioOp, MIN_CLIP_SECONDS, STUDIO_OPS } from '../../../common/studio/studioOps.js';
import { createStudioProject, IStudioClip, IStudioProject, studioTrackAudible } from '../../../common/studio/studioProject.js';
import { applyStudioOps, createStudioState, describeStudio, IStudioActor, IStudioState, parseStudioState, redoStudio, revertStudioEntry, serializeStudioState, STUDIO_HUMAN, STUDIO_MASTER_CHANGE_ID, undoStudio } from '../../../common/studio/studioState.js';

const AGENT: IStudioActor = { kind: 'agent', id: 'chat-1', name: 'Editor' };

suite('Volt Studio operations: mix, keys, transitions, trims', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let newId: (prefix: string) => string;
	let clock: number;

	setup(() => {
		let next = 0;
		newId = prefix => `${prefix}-${++next}`;
		clock = 1000;
	});

	/** Applies `ops` as one change, checks that undoing it gives the project back and redoing it the change, and returns the changed state. */
	function apply(state: IStudioState, ops: IStudioOp[], actor = STUDIO_HUMAN, extra?: { base?: number }): IStudioState {
		const result = applyStudioOps(state, ops, { actor, now: ++clock, newId, ...extra });
		assert.strictEqual(result.error, undefined);
		const undone = undoStudio(result.state, STUDIO_HUMAN, ++clock);
		assert.strictEqual(undone.error, undefined);
		assert.deepStrictEqual(undone.state.project, state.project, 'undo gives the project back');
		assert.deepStrictEqual(redoStudio(undone.state, STUDIO_HUMAN, ++clock).state.project, result.state.project, 'redo gives the change back');
		return result.state;
	}

	function refuse(state: IStudioState, ops: IStudioOp[], actor = STUDIO_HUMAN, extra?: { base?: number }): string {
		const result = applyStudioOps(state, ops, { actor, now: ++clock, newId, ...extra });
		assert.ok(result.error, 'expected a refusal');
		assert.strictEqual(result.state, state);
		return result.error;
	}

	function clip(state: IStudioState | IStudioProject, id: string): IStudioClip {
		const project = 'project' in state ? state.project : state;
		return project.clips.find(candidate => candidate.id === id) ?? assert.fail(`no clip ${id}`);
	}

	/** Three shots of a 30 s film cut together on V1 (0-4, 4-8, 8-12), a title, a silent clip and a still above, music under. */
	function base(): IStudioState {
		const result = applyStudioOps(createStudioState(createStudioProject('p1', 'Promo')), [
			{ type: 'add_asset', id: 'film', kind: 'video', path: 'film.mp4', duration: 30, width: 1920, height: 1080, hasAudio: true },
			{ type: 'add_asset', id: 'mute', kind: 'video', path: 'mute.mp4', duration: 10, hasAudio: false },
			{ type: 'add_asset', id: 'still', kind: 'image', path: 'still.png', width: 800, height: 600 },
			{ type: 'add_asset', id: 'song', kind: 'audio', path: 'song.mp3', duration: 30 },
			{ type: 'add_track', id: 'v1', kind: 'video' },
			{ type: 'add_track', id: 'v2', kind: 'overlay' },
			{ type: 'add_track', id: 't1', kind: 'text' },
			{ type: 'add_track', id: 'a1', kind: 'audio' },
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'film', in: 2, duration: 4 },
			{ type: 'add_clip', id: 'c2', track: 'v1', asset: 'film', in: 10, duration: 4 },
			{ type: 'add_clip', id: 'c3', track: 'v1', asset: 'film', in: 20, duration: 4 },
			{ type: 'add_clip', id: 'quiet', track: 'v2', asset: 'mute', start: 0, duration: 2 },
			{ type: 'add_clip', id: 'pic', track: 'v2', asset: 'still', start: 2, duration: 2 },
			{ type: 'add_clip', id: 'tx', track: 't1', text: 'Hi', start: 0, duration: 4 },
			{ type: 'add_clip', id: 'm1', track: 'a1', asset: 'song', duration: 12 },
		], { actor: STUDIO_HUMAN, now: 1, newId });
		assert.strictEqual(result.error, undefined);
		return result.state;
	}

	test('every operation in the catalog is applied by something', () => {
		// An operation the catalog lists and the switch forgets would return undefined.
		for (const type of Object.keys(STUDIO_OPS)) {
			const result = applyStudioOps(base(), [{ type } as IStudioOp], { actor: STUDIO_HUMAN, now: 1, newId });
			assert.ok(result.error !== undefined || result.entry, type);
		}
	});

	test('undo walks back through changes to the same clip, and redo forward again', () => {
		const start = base();
		let state = apply(start, [{ type: 'slip_clip', id: 'c2', by: 1 }]);
		state = apply(state, [{ type: 'set_clip', id: 'c2', pan: 0.5 }]);
		state = apply(state, [{ type: 'roll_edit', id: 'c1', at: 5 }]);
		const changed = state.project;
		for (const want of [[4, 11, 0.5], [4, 11, undefined], [4, 10, undefined]]) {
			const undone = undoStudio(state, STUDIO_HUMAN, ++clock);
			assert.strictEqual(undone.error, undefined);
			state = undone.state;
			assert.deepStrictEqual([clip(state, 'c2').start, clip(state, 'c2').in, clip(state, 'c2').pan], want);
		}
		assert.deepStrictEqual(state.project, start.project);
		for (let i = 0; i < 3; i++) {
			const redone = redoStudio(state, STUDIO_HUMAN, ++clock);
			assert.strictEqual(redone.error, undefined);
			state = redone.state;
		}
		assert.deepStrictEqual(state.project, changed);
		// A change in the middle cannot be taken out from under a later one to the same clip.
		assert.match(revertStudioEntry(state, state.log[1].id, STUDIO_HUMAN, ++clock).error ?? '', /clip c2 was changed again afterwards/);
	});

	test('a track\'s solo, fader, pan and group; defaults are not written', () => {
		let state = apply(base(), [{ type: 'update_track', id: 'a1', solo: true, volume: 0.5, pan: -0.25, group: 'music' }]);
		assert.deepStrictEqual(state.project.tracks[3], { id: 'a1', kind: 'audio', name: 'Audio 1', solo: true, volume: 0.5, pan: -0.25, group: 'music' });
		assert.deepStrictEqual(state.project.tracks.map(track => studioTrackAudible(state.project, track)), [false, false, false, true]);
		state = apply(state, [{ type: 'update_track', id: 'a1', solo: false, volume: 1, pan: 0, group: null }]);
		assert.deepStrictEqual(state.project.tracks[3], { id: 'a1', kind: 'audio', name: 'Audio 1' });
		assert.match(refuse(state, [{ type: 'update_track', id: 'a1', volume: 3 }]), /between 0 and 2/);
		assert.match(refuse(state, [{ type: 'update_track', id: 'a1', pan: 2 }]), /between -1 and 1/);
	});

	test('tracks of one group are muted, soloed, hidden and locked together', () => {
		let state = apply(base(), [{ type: 'update_track', id: 'v1', group: 'picture' }, { type: 'update_track', id: 'v2', group: 'picture' }]);
		state = apply(state, [{ type: 'update_track', id: 'v1', muted: true, locked: true, name: 'Main' }]);
		assert.deepStrictEqual(state.project.tracks.slice(0, 3).map(track => [track.name, !!track.muted, !!track.locked]), [['Main', true, true], ['Overlay 1', true, true], ['Text 1', false, false]]);
		state = apply(state, [{ type: 'update_track', id: 'v2', locked: false }]);
		assert.ok(!state.project.tracks[0].locked && state.project.tracks[0].muted);
	});

	test('a clip\'s pan and group', () => {
		let state = apply(base(), [{ type: 'set_clip', id: 'm1', pan: 0.5, group: 'g1' }, { type: 'set_clip', id: 'c1', group: 'g1' }]);
		assert.deepStrictEqual([clip(state, 'm1').pan, clip(state, 'm1').group, clip(state, 'c1').group], [0.5, 'g1', 'g1']);
		state = apply(state, [{ type: 'set_clip', id: 'm1', pan: 0, group: null }]);
		assert.ok(!('pan' in clip(state, 'm1')) && !('group' in clip(state, 'm1')));
		assert.match(refuse(state, [{ type: 'set_clip', id: 'm1', pan: -3 }]), /between -1 and 1/);
	});

	test('effects go where they can work: sound effects on sound, picture effects on pictures; a LUT needs its file', () => {
		let state = apply(base(), [
			{ type: 'add_effect', clip: 'm1', effect: 'compressor', id: 'comp' },
			{ type: 'add_effect', clip: 'c1', effect: 'highpass', id: 'hp', params: { freq: 5 } },
			{ type: 'add_effect', clip: 'c1', effect: 'lut', id: 'look', file: 'looks/teal.cube', params: { intensity: 0.5 } },
		]);
		assert.deepStrictEqual(clip(state, 'm1').effects, [{ id: 'comp', type: 'compressor', params: { threshold: -18, ratio: 3, attack: 10, release: 150, makeup: 0 } }]);
		assert.deepStrictEqual(clip(state, 'c1').effects, [{ id: 'hp', type: 'highpass', params: { freq: 20 } }, { id: 'look', type: 'lut', params: { intensity: 0.5 }, file: 'looks/teal.cube' }]);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'quiet', effect: 'reverb' }]), /sound effect.*no sound/);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'pic', effect: 'eq' }]), /no sound/);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'tx', effect: 'gate' }]), /no sound/);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'm1', effect: 'blur' }]), /picture effect.*audio track/);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'c1', effect: 'lut' }]), /needs `file`/);
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'c1', effect: 'blur', file: 'x.cube' }]), /takes no file/);
		// A place in the stack, a move, and an update that keeps the file.
		state = apply(state, [{ type: 'add_effect', clip: 'c1', effect: 'exposure', id: 'exp', index: 0 }]);
		assert.deepStrictEqual(clip(state, 'c1').effects!.map(effect => effect.id), ['exp', 'hp', 'look']);
		state = apply(state, [{ type: 'move_effect', clip: 'c1', id: 'exp', index: 2 }]);
		assert.deepStrictEqual(clip(state, 'c1').effects!.map(effect => effect.id), ['hp', 'look', 'exp']);
		state = apply(state, [{ type: 'update_effect', clip: 'c1', id: 'look', params: { intensity: 0.8 }, off: true }]);
		assert.deepStrictEqual(clip(state, 'c1').effects![1], { id: 'look', type: 'lut', params: { intensity: 0.8 }, off: true, file: 'looks/teal.cube' });
		assert.match(refuse(state, [{ type: 'move_effect', clip: 'c1', id: 'nope', index: 0 }]), /no effect nope/);
		assert.match(refuse(state, [{ type: 'move_effect', clip: 'c1', id: 'exp', index: 9 }]), /between 0 and 2/);
	});

	test('keys: in time order, inside the clip and the property\'s range, one per time; null clears', () => {
		let state = apply(base(), [{ type: 'set_keyframes', id: 'c1', prop: 'opacity', keys: [{ t: 3, value: 5 }, { t: 1, value: -1, ease: 'inOut' }, { t: 1, value: 0.2, ease: 'hold' }, { t: 99, value: 0.5 }] }]);
		assert.deepStrictEqual(clip(state, 'c1').keyframes, { opacity: [{ t: 1, value: 0.2, ease: 'hold' }, { t: 3, value: 1 }, { t: 4, value: 0.5 }] });
		state = apply(state, [{ type: 'set_keyframes', id: 'c1', prop: 'volume', keys: [{ t: 0, value: 0, ease: 'linear' }, { t: 1, value: 1 }] }]);
		assert.deepStrictEqual(Object.keys(clip(state, 'c1').keyframes!), ['opacity', 'volume']);
		state = apply(state, [{ type: 'set_keyframes', id: 'c1', prop: 'opacity', keys: null }]);
		assert.deepStrictEqual(Object.keys(clip(state, 'c1').keyframes!), ['volume']);
		state = apply(state, [{ type: 'set_keyframes', id: 'c1', prop: 'volume', keys: [] }]);
		assert.ok(!('keyframes' in clip(state, 'c1')));
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'c1', prop: 'blur', keys: [] }]), /`prop` is one of x, y, scale, rotate, opacity, volume/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'm1', prop: 'x', keys: [{ t: 0, value: 0 }] }]), /no picture/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'quiet', prop: 'volume', keys: [{ t: 0, value: 0 }] }]), /no sound/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'tx', prop: 'scale', keys: [{ t: 0, value: 1 }] }]), /text clip animates x, y and opacity/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'c1', prop: 'x', keys: [{ t: 0, value: 0, ease: 'bounce' }] }]), /`ease` is one of/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'c1', prop: 'x', keys: [{ t: 'soon', value: 0 }] }]), /each key is/);
		assert.match(refuse(state, [{ type: 'set_keyframes', id: 'c1', prop: 'x', keys: 'none' }]), /list of/);
	});

	test('transitions: half a second by default, never longer than the clip, null removes', () => {
		let state = apply(base(), [{ type: 'set_transition', id: 'c2', edge: 'in', transition: 'dissolve' }, { type: 'set_transition', id: 'c2', edge: 'out', transition: 'wipeLeft', duration: 60, ease: 'linear' }]);
		assert.deepStrictEqual([clip(state, 'c2').transitionIn, clip(state, 'c2').transitionOut], [{ type: 'dissolve', duration: 0.5 }, { type: 'wipeLeft', duration: 4, ease: 'linear' }]);
		// Fields left out keep what the edge has.
		state = apply(state, [{ type: 'set_transition', id: 'c2', edge: 'in', duration: 1, ease: 'out' }]);
		assert.deepStrictEqual(clip(state, 'c2').transitionIn, { type: 'dissolve', duration: 1, ease: 'out' });
		state = apply(state, [{ type: 'set_transition', id: 'c2', edge: 'in', ease: 'inOut' }, { type: 'set_transition', id: 'c2', edge: 'out', transition: null }]);
		assert.deepStrictEqual(clip(state, 'c2').transitionIn, { type: 'dissolve', duration: 1 });
		assert.ok(!('transitionOut' in clip(state, 'c2')));
		// A sound takes one too: it is a fade.
		state = apply(state, [{ type: 'set_transition', id: 'm1', edge: 'out', transition: 'fade', duration: 2 }]);
		assert.match(refuse(state, [{ type: 'set_transition', id: 'c1', edge: 'in', transition: 'spin' }]), /transitions are dissolve, fade, wipeLeft/);
		assert.match(refuse(state, [{ type: 'set_transition', id: 'c1', edge: 'middle', transition: 'fade' }]), /`edge` is in or out/);
		assert.match(refuse(state, [{ type: 'set_transition', id: 'c1', edge: 'in' }]), /give `transition`/);
		assert.match(refuse(state, [{ type: 'set_transition', id: 'c1', edge: 'in', transition: 'fade', ease: 'hold' }]), /linear, in, out or inOut/);
	});

	test('a split shares the keys out and leaves each transition on its edge; trimming the start counts the keys again', () => {
		let state = apply(base(), [
			{ type: 'set_keyframes', id: 'c1', prop: 'scale', keys: [{ t: 0, value: 1, ease: 'linear' }, { t: 4, value: 2 }] },
			{ type: 'set_keyframes', id: 'c1', prop: 'opacity', keys: [{ t: 0, value: 0, ease: 'hold' }, { t: 0.5, value: 1 }] },
			{ type: 'set_transition', id: 'c1', edge: 'in', transition: 'dissolve' },
			{ type: 'set_transition', id: 'c1', edge: 'out', transition: 'fade' },
		]);
		state = apply(state, [{ type: 'split_clip', id: 'c1', at: 1, newId: 'c1b' }]);
		assert.deepStrictEqual(clip(state, 'c1').keyframes, { scale: [{ t: 0, value: 1, ease: 'linear' }, { t: 1, value: 1.25 }], opacity: [{ t: 0, value: 0, ease: 'hold' }, { t: 0.5, value: 1 }] });
		// The second half starts with the value the first ended on, and a property whose keys are all behind it holds its last.
		assert.deepStrictEqual(clip(state, 'c1b').keyframes, { scale: [{ t: 0, value: 1.25, ease: 'linear' }, { t: 3, value: 2 }], opacity: [{ t: 0, value: 1 }] });
		assert.deepStrictEqual([clip(state, 'c1').transitionIn?.type, clip(state, 'c1').transitionOut, clip(state, 'c1b').transitionIn, clip(state, 'c1b').transitionOut?.type], ['dissolve', undefined, undefined, 'fade']);

		state = apply(state, [{ type: 'set_keyframes', id: 'c2', prop: 'opacity', keys: [{ t: 1, value: 0, ease: 'linear' }, { t: 3, value: 1 }] }]);
		const later = apply(state, [{ type: 'trim_clip', id: 'c2', start: 6 }]);
		assert.deepStrictEqual([clip(later, 'c2').in, clip(later, 'c2').keyframes], [12, { opacity: [{ t: 0, value: 0.5, ease: 'linear' }, { t: 1, value: 1 }] }]);
		// Pulled earlier, the keys stay at their moments on the timeline.
		const earlier = apply(apply(state, [{ type: 'remove_clip', id: 'c1b' }]), [{ type: 'trim_clip', id: 'c2', start: 3 }]);
		assert.deepStrictEqual(clip(earlier, 'c2').keyframes, { opacity: [{ t: 2, value: 0, ease: 'linear' }, { t: 4, value: 1 }] });
		// remove_range cuts a clip in two the same way.
		const holed = apply(state, [{ type: 'remove_range', from: 5, to: 6, ripple: false }]);
		assert.deepStrictEqual(holed.project.clips.filter(candidate => candidate.trackId === 'v1' && candidate.start >= 4 && candidate.start < 8).map(candidate => candidate.keyframes), [{ opacity: [{ t: 1, value: 0 }] }, { opacity: [{ t: 0, value: 0.5, ease: 'linear' }, { t: 1, value: 1 }] }]);
	});

	test('ripple trim: the edge moves and what follows on the track moves with it', () => {
		const start = base();
		let state = apply(start, [{ type: 'ripple_trim', id: 'c2', end: 6 }]);
		assert.deepStrictEqual(['c1', 'c2', 'c3', 'm1'].map(id => [clip(state, id).start, clip(state, id).duration]), [[0, 4], [4, 2], [6, 4], [0, 12]]);
		// The start edge: the clip stays put and shows later media; the gap it would leave is closed.
		state = apply(start, [{ type: 'ripple_trim', id: 'c2', start: 5 }]);
		assert.deepStrictEqual([clip(state, 'c2').start, clip(state, 'c2').in, clip(state, 'c2').duration, clip(state, 'c3').start], [4, 11, 3, 7]);
		// Longer pushes what follows away.
		state = apply(start, [{ type: 'ripple_trim', id: 'c1', end: 10 }]);
		assert.deepStrictEqual(['c1', 'c2', 'c3'].map(id => clip(state, id).start), [0, 10, 14]);
		// Both edges at once.
		state = apply(start, [{ type: 'ripple_trim', id: 'c2', start: 5, end: 7 }]);
		assert.deepStrictEqual([clip(state, 'c2').start, clip(state, 'c2').in, clip(state, 'c2').duration, clip(state, 'c3').start], [4, 11, 2, 6]);
		assert.match(refuse(start, [{ type: 'ripple_trim', id: 'c2' }]), /give `start` or `end`/);
		assert.match(refuse(start, [{ type: 'ripple_trim', id: 'c2', end: 4 }]), /leaves nothing/);
		const locked = apply(start, [{ type: 'update_track', id: 'v1', locked: true }]);
		assert.match(refuse(locked, [{ type: 'ripple_trim', id: 'c2', end: 6 }]), /locked track/);
	});

	test('roll edit: the cut between two clips moves, nothing else does', () => {
		const start = base();
		const state = apply(start, [{ type: 'roll_edit', id: 'c1', at: 5 }]);
		assert.deepStrictEqual(['c1', 'c2', 'c3'].map(id => [clip(state, id).start, clip(state, id).duration, clip(state, id).in]), [[0, 5, 2], [5, 3, 11], [8, 4, 20]]);
		// Keys of the clip whose start moved are counted again.
		const keyed = apply(apply(start, [{ type: 'set_keyframes', id: 'c2', prop: 'x', keys: [{ t: 0, value: 0, ease: 'linear' }, { t: 4, value: 0.4 }] }]), [{ type: 'roll_edit', id: 'c1', at: 5 }]);
		assert.deepStrictEqual(clip(keyed, 'c2').keyframes, { x: [{ t: 0, value: 0.1, ease: 'linear' }, { t: 3, value: 0.4 }] });
		// The cut stops where a clip would be left with nothing.
		const far = apply(start, [{ type: 'roll_edit', id: 'c1', at: 100 }]);
		assert.ok(Math.abs(clip(far, 'c2').duration - MIN_CLIP_SECONDS) < 1e-9 && Math.abs(clip(far, 'c1').duration - (8 - MIN_CLIP_SECONDS)) < 1e-9);
		// And where the later clip has no earlier media to show.
		const tail = apply(start, [{ type: 'add_clip', id: 'c4', track: 'v1', asset: 'film', in: 0, duration: 2 }]);
		assert.match(refuse(tail, [{ type: 'roll_edit', id: 'c3', at: 9 }]), /Nothing changed/);
		assert.match(refuse(start, [{ type: 'roll_edit', id: 'c3', at: 9 }]), /no clip starts where c3 ends/);
	});

	test('slip: the same place and length, other media', () => {
		const start = base();
		assert.deepStrictEqual([3, -100, 100].map(by => clip(apply(start, [{ type: 'slip_clip', id: 'c2', by }]), 'c2')).map(slipped => [slipped.start, slipped.duration, slipped.in]), [[4, 4, 13], [4, 4, 0], [4, 4, 26]]);
		assert.match(refuse(start, [{ type: 'slip_clip', id: 'pic', by: 1 }]), /no media with a length/);
		assert.match(refuse(start, [{ type: 'slip_clip', id: 'tx', by: 1 }]), /no media with a length/);
		assert.match(refuse(start, [{ type: 'slip_clip', id: 'c2' }]), /give `by`/);
	});

	test('slide: a clip moves between its neighbours, which give and take the room', () => {
		const start = base();
		const state = apply(start, [{ type: 'slide_clip', id: 'c2', by: 1 }]);
		assert.deepStrictEqual(['c1', 'c2', 'c3'].map(id => [clip(state, id).start, clip(state, id).duration, clip(state, id).in]), [[0, 5, 2], [5, 4, 10], [9, 3, 21]]);
		const back = apply(start, [{ type: 'slide_clip', id: 'c2', by: -1.5 }]);
		assert.deepStrictEqual(['c1', 'c2', 'c3'].map(id => [clip(back, id).start, clip(back, id).duration, clip(back, id).in]), [[0, 2.5, 2], [2.5, 4, 10], [6.5, 5.5, 18.5]]);
		// As far as the neighbours last.
		const most = apply(start, [{ type: 'slide_clip', id: 'c2', by: 50 }]);
		assert.ok(Math.abs(clip(most, 'c3').duration - MIN_CLIP_SECONDS) < 1e-6 && Math.abs(clip(most, 'c1').duration + clip(most, 'c2').duration + clip(most, 'c3').duration - 12) < 1e-6);
		// With no neighbours it is a move.
		assert.strictEqual(clip(apply(start, [{ type: 'slide_clip', id: 'tx', by: 2 }]), 'tx').start, 2);
	});

	test('markers: a note, a length, and changes to them', () => {
		let state = apply(base(), [{ type: 'add_marker', id: 'mk', at: 3, label: 'Drop', note: 'Cut here', duration: 2, color: '#ff0000' }, { type: 'add_marker', id: 'end', at: 9, label: 'End' }]);
		assert.deepStrictEqual(state.project.markers[0], { id: 'mk', at: 3, label: 'Drop', color: '#ff0000', note: 'Cut here', duration: 2 });
		state = apply(state, [{ type: 'update_marker', id: 'mk', at: 10, label: 'Late drop', duration: 0, note: '' }]);
		assert.deepStrictEqual(state.project.markers, [{ id: 'end', at: 9, label: 'End' }, { id: 'mk', at: 10, label: 'Late drop', color: '#ff0000' }]);
		assert.match(refuse(state, [{ type: 'update_marker', id: 'nope', at: 1 }]), /no marker nope/);
	});

	test('an asset: what the file says when it is brought in, and a relink', () => {
		let state = apply(base(), [{ type: 'add_asset', id: 'vo', kind: 'audio', path: 'vo.wav', duration: 5, codec: 'pcm_s16le', channels: 1, sampleRate: 44100, size: 441044 }]);
		assert.deepStrictEqual(state.project.assets.at(-1), { id: 'vo', kind: 'audio', path: 'vo.wav', name: 'vo.wav', duration: 5, codec: 'pcm_s16le', channels: 1, sampleRate: 44100, size: 441044, origin: 'imported' });
		state = apply(state, [{ type: 'update_asset', id: 'vo', path: '/takes/vo-2.wav', name: 'Voice', duration: 6, channels: 2 }]);
		assert.deepStrictEqual(state.project.assets.at(-1), { id: 'vo', kind: 'audio', path: '/takes/vo-2.wav', name: 'Voice', duration: 6, codec: 'pcm_s16le', channels: 2, sampleRate: 44100, size: 441044, origin: 'imported' });
		assert.match(refuse(state, [{ type: 'update_asset', id: 'nope', name: 'x' }]), /no asset nope/);
	});

	test('the master bus: its own thing in the history, gone when it says nothing', () => {
		const start = base();
		let state = apply(start, [{ type: 'set_master', volume: 1, loudness: -14, limiter: true }]);
		assert.deepStrictEqual(state.project.master, { loudness: -14, limiter: true });
		assert.deepStrictEqual(state.log.at(-1)!.changes, [{ entity: 'project', id: STUDIO_MASTER_CHANGE_ID, after: { loudness: -14, limiter: true } }]);
		state = apply(state, [{ type: 'set_master', volume: 0.8 }]);
		assert.deepStrictEqual(state.project.master, { volume: 0.8, loudness: -14, limiter: true });
		// It survives the file, and so does its undo.
		const read = parseStudioState(serializeStudioState(state))!;
		assert.deepStrictEqual(read.project, state.project);
		assert.deepStrictEqual(undoStudio(undoStudio(read, STUDIO_HUMAN, ++clock).state, STUDIO_HUMAN, ++clock).state.project, start.project);
		const off = apply(state, [{ type: 'set_master', volume: 1, loudness: null, limiter: false }]);
		assert.ok(!('master' in off.project));
		assert.match(refuse(state, [{ type: 'set_master' }]), /give `volume`, `loudness` or `limiter`/);
		assert.match(refuse(state, [{ type: 'set_master', loudness: -2 }]), /between -30 and -8/);

		// A rename by someone else since the agent read is not a conflict with the bus; another change to the bus is.
		const renamed = apply(start, [{ type: 'set_project', name: 'Promo 2' }]);
		const both = apply(renamed, [{ type: 'set_master', limiter: true }], AGENT, { base: start.revision });
		assert.deepStrictEqual([both.project.name, both.project.master], ['Promo 2', { limiter: true }]);
		assert.match(refuse(apply(start, [{ type: 'set_master', volume: 0.5 }]), [{ type: 'set_master', limiter: true }], AGENT, { base: start.revision }), /Someone else changed project master/);
		// One of the two can be taken back on its own.
		const reverted = revertStudioEntry(both, both.log.at(-2)!.id, STUDIO_HUMAN, ++clock);
		assert.deepStrictEqual([reverted.state.project.name, reverted.state.project.master], ['Promo', { limiter: true }]);
	});

	test('what an agent reads: the mix, the keys, the transitions, the view', () => {
		const state = apply(base(), [
			{ type: 'update_track', id: 'a1', solo: true, volume: 0.4, pan: 0.1, group: 'music' },
			{ type: 'set_clip', id: 'c2', pan: -0.5, group: 'g' },
			{ type: 'set_keyframes', id: 'c2', prop: 'scale', keys: [{ t: 0, value: 1, ease: 'linear' }, { t: 4, value: 1.2 }] },
			{ type: 'set_transition', id: 'c2', edge: 'in', transition: 'dissolve' },
			{ type: 'add_effect', clip: 'c2', effect: 'lut', id: 'look', file: 'a.cube' },
			{ type: 'add_marker', id: 'mk', at: 3, label: 'Drop', note: 'Cut here', duration: 2 },
			{ type: 'set_master', loudness: -14, limiter: true },
		]);
		const read = describeStudio(state, { history: 1, view: { time: 5.25, selection: ['c2', 'gone'] } }) as { tracks: { solo?: boolean; volume?: number; pan?: number; group?: string; clips: Record<string, unknown>[] }[]; master: unknown; markers: unknown[]; view: unknown; recent: { changed: string[] }[] };
		assert.deepStrictEqual([read.tracks[3].solo, read.tracks[3].volume, read.tracks[3].pan, read.tracks[3].group], [true, 0.4, 0.1, 'music']);
		const c2 = read.tracks[0].clips[1];
		assert.deepStrictEqual([c2.pan, c2.group, c2.keyframes, c2.transitionIn, c2.effects], [-0.5, 'g', { scale: [[0, 1, 'linear'], [4, 1.2]] }, { type: 'dissolve', duration: 0.5 }, [{ id: 'look', type: 'lut', intensity: 1, file: 'a.cube' }]]);
		assert.deepStrictEqual(read.master, { loudness: -14, limiter: true });
		assert.deepStrictEqual(read.markers, [{ id: 'mk', at: 3, label: 'Drop', duration: 2, note: 'Cut here' }]);
		assert.deepStrictEqual(read.view, { playhead: 5.25, selected: ['c2'] });
		assert.ok(read.recent[0].changed.includes('~master') && read.recent[0].changed.includes('~clip c2'));
		assert.ok(!('view' in describeStudio(state)) && !('view' in describeStudio(state, { view: { selection: ['gone'] } })));
	});
});
