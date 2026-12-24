/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IStudioOp } from '../../../common/studio/studioOps.js';
import { createStudioProject, studioClipsAt, studioDuration, studioSnap, studioSnapTimes, studioTrackClips } from '../../../common/studio/studioProject.js';
import { acceptStudioProposal, addStudioCheckpoint, applyStudioOps, createStudioState, describeStudio, IStudioActor, IStudioState, parseStudioState, previewStudioProposals, redoStudio, rejectStudioProposal, restoreStudioCheckpoint, revertStudioEntry, serializeStudioState, STUDIO_HUMAN, studioProposals, undoStudio } from '../../../common/studio/studioState.js';

const AGENT: IStudioActor = { kind: 'agent', id: 'chat-1', name: 'Editor' };

function ids() {
	let next = 0;
	return (prefix: string) => `${prefix}-${++next}`;
}

suite('Volt Studio project', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let newId: (prefix: string) => string;
	let clock: number;

	function apply(state: IStudioState, ops: IStudioOp[], actor = STUDIO_HUMAN, extra?: { propose?: boolean; base?: number; note?: string }): IStudioState {
		const result = applyStudioOps(state, ops, { actor, now: ++clock, newId, ...extra });
		assert.strictEqual(result.error, undefined);
		return result.state;
	}

	function refuse(state: IStudioState, ops: IStudioOp[], actor = STUDIO_HUMAN, extra?: { propose?: boolean; base?: number }): string {
		const result = applyStudioOps(state, ops, { actor, now: ++clock, newId, ...extra });
		assert.ok(result.error, 'expected a refusal');
		assert.strictEqual(result.state, state, 'a refused change leaves the state as it was');
		return result.error;
	}

	/** A 10 s video with sound on V1, and its music on A1. */
	function base(): IStudioState {
		return apply(createStudioState(createStudioProject('p1', 'Promo')), [
			{ type: 'add_asset', id: 'film', kind: 'video', path: 'film.mp4', duration: 10, width: 1920, height: 1080, hasAudio: true },
			{ type: 'add_asset', id: 'song', kind: 'audio', path: 'song.mp3', duration: 30 },
			{ type: 'add_track', id: 'v1', kind: 'video' },
			{ type: 'add_track', id: 'a1', kind: 'audio' },
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'film' },
			{ type: 'add_clip', id: 'm1', track: 'a1', asset: 'song', duration: 10, volume: 0.5 },
		]);
	}

	setup(() => {
		newId = ids();
		clock = 1000;
	});

	test('a batch is one entry, and builds the timeline', () => {
		const state = base();
		assert.strictEqual(state.log.length, 1);
		assert.strictEqual(state.revision, 1);
		assert.strictEqual(studioDuration(state.project), 10);
		assert.deepStrictEqual(state.project.tracks.map(track => track.name), ['Video 1', 'Audio 1']);
		assert.deepStrictEqual(studioClipsAt(state.project, 5).map(clip => clip.id), ['c1', 'm1']);
		assert.strictEqual(state.project.clips.find(clip => clip.id === 'c1')!.origin, 'human');
	});

	test('a failing operation applies none of its batch', () => {
		const state = base();
		const error = refuse(state, [{ type: 'split_clip', id: 'c1', at: 4 }, { type: 'remove_clip', id: 'nope' }]);
		assert.match(error, /Operation 2 of 2 failed, so none were applied/);
		assert.match(refuse(state, [{ type: 'warp_clip' as 'set_clip', id: 'c1' }]), /Unknown operation/);
		assert.match(refuse(state, [{ type: 'set_clip', id: 'c1', loudness: 2 }]), /not loudness/);
		assert.match(refuse(state, [{ type: 'add_clip', track: 'v1', asset: 'song' }]), /audio track/);
	});

	test('split keeps the media in place, and trim cannot pass the asset', () => {
		let state = apply(base(), [{ type: 'split_clip', id: 'c1', at: 4, newId: 'c2' }]);
		const [first, second] = studioTrackClips(state.project, 'v1');
		assert.deepStrictEqual([first.start, first.duration, first.in], [0, 4, 0]);
		assert.deepStrictEqual([second.id, second.start, second.duration, second.in], ['c2', 4, 6, 4]);
		state = apply(state, [{ type: 'trim_clip', id: 'c2', start: 6, end: 99 }]);
		const trimmed = state.project.clips.find(clip => clip.id === 'c2')!;
		assert.deepStrictEqual([trimmed.start, trimmed.duration, trimmed.in], [6, 4, 6]);
	});

	test('remove_range cuts every track and closes the gap', () => {
		const state = apply(base(), [{ type: 'remove_range', from: 2, to: 5 }]);
		const video = studioTrackClips(state.project, 'v1');
		assert.deepStrictEqual(video.map(clip => [clip.start, clip.duration, clip.in]), [[0, 2, 0], [2, 5, 5]]);
		assert.deepStrictEqual(studioTrackClips(state.project, 'a1').map(clip => [clip.start, clip.duration, clip.in]), [[0, 2, 0], [2, 5, 5]]);
		assert.strictEqual(studioDuration(state.project), 7);
	});

	test('speed, transform, effects and text', () => {
		let state = apply(base(), [
			{ type: 'set_clip', id: 'c1', speed: 2 },
			{ type: 'set_transform', id: 'c1', scale: 1.2, crop: { x: 0.1, y: 0, w: 0.5, h: 1 } },
			{ type: 'add_effect', clip: 'c1', effect: 'blur', id: 'fx1', params: { radius: 500 } },
			{ type: 'add_track', id: 't1', kind: 'text' },
			{ type: 'add_clip', id: 'title', track: 't1', text: 'Hello', start: 1, duration: 2 },
			{ type: 'set_text', id: 'title', content: 'Hello there', size: 0.1, color: '#ffcc00' },
		]);
		const clip = state.project.clips.find(candidate => candidate.id === 'c1')!;
		assert.strictEqual(clip.duration, 5, 'twice as fast is half as long');
		assert.strictEqual(clip.transform!.scale, 1.2);
		assert.strictEqual(clip.effects![0].params.radius, 50, 'numbers are kept in range');
		assert.strictEqual(state.project.clips.find(candidate => candidate.id === 'title')!.text!.content, 'Hello there');
		assert.match(refuse(state, [{ type: 'add_effect', clip: 'c1', effect: 'blur', params: { strength: 1 } }]), /blur takes radius/);
		state = apply(state, [{ type: 'set_transform', id: 'c1', scale: 1, crop: null }]);
		assert.strictEqual(state.project.clips.find(candidate => candidate.id === 'c1')!.transform, undefined, 'an identity transform is dropped');
	});

	test('a track can be unlocked, unmuted and shown again', () => {
		const set = apply(base(), [{ type: 'update_track', id: 'v1', locked: true, muted: true, hidden: true }]);
		const track = () => set.project.tracks.find(candidate => candidate.id === 'v1')!;
		assert.deepStrictEqual([track().locked, track().muted, track().hidden], [true, true, true]);
		const cleared = apply(set, [{ type: 'update_track', id: 'v1', locked: false, muted: false }]);
		const after = cleared.project.tracks.find(candidate => candidate.id === 'v1')!;
		assert.deepStrictEqual([after.locked, after.muted, after.hidden], [undefined, undefined, true]);
		// And then it takes changes again.
		assert.ok(apply(cleared, [{ type: 'remove_clip', id: 'c1' }]));
	});

	test('locked tracks refuse changes', () => {
		const state = apply(base(), [{ type: 'update_track', id: 'v1', locked: true }]);
		assert.match(refuse(state, [{ type: 'remove_clip', id: 'c1' }]), /locked track/);
		const cut = apply(state, [{ type: 'remove_range', from: 1, to: 2 }]);
		assert.strictEqual(studioTrackClips(cut.project, 'v1').length, 1, 'the locked track is left whole');
		assert.strictEqual(studioTrackClips(cut.project, 'a1').length, 2);
	});

	test('undo and redo put every thing back', () => {
		const start = base();
		const cut = apply(start, [{ type: 'remove_range', from: 2, to: 5 }]);
		const undone = undoStudio(cut, STUDIO_HUMAN, ++clock);
		assert.strictEqual(undone.error, undefined);
		assert.deepStrictEqual(undone.state.project, start.project);
		assert.strictEqual(undone.state.log[1].status, 'undone');
		const redone = redoStudio(undone.state, STUDIO_HUMAN, ++clock);
		assert.deepStrictEqual(redone.state.project, cut.project);
		assert.strictEqual(redoStudio(redone.state, STUDIO_HUMAN, ++clock).error, 'Nothing to redo.');
	});

	test('one change can be taken back unless a later one touched the same thing', () => {
		let state = apply(base(), [{ type: 'add_marker', id: 'mk', at: 3, label: 'Beat' }]);
		const markerEntry = state.log[state.log.length - 1].id;
		state = apply(state, [{ type: 'set_clip', id: 'c1', volume: 0.2 }], AGENT);
		const volumeEntry = state.log[state.log.length - 1].id;
		const reverted = revertStudioEntry(state, markerEntry, STUDIO_HUMAN, ++clock);
		assert.strictEqual(reverted.error, undefined);
		assert.strictEqual(reverted.state.project.markers.length, 0);
		assert.strictEqual(reverted.state.project.clips.find(clip => clip.id === 'c1')!.volume, 0.2, 'the agent\'s later change stays');
		const later = apply(state, [{ type: 'set_clip', id: 'c1', volume: 0.9 }]);
		assert.match(revertStudioEntry(later, volumeEntry, STUDIO_HUMAN, ++clock).error!, /changed again afterwards/);
	});

	test('a stale base is a conflict only on the same things', () => {
		const state = base();
		const human = apply(state, [{ type: 'set_clip', id: 'c1', volume: 0.3 }]);
		const result = applyStudioOps(human, [{ type: 'set_clip', id: 'c1', speed: 2 }], { actor: AGENT, now: ++clock, newId, base: state.revision });
		assert.deepStrictEqual(result.conflicts, [{ entity: 'clip', id: 'c1', by: 'user', revision: 2 }]);
		assert.strictEqual(result.state, human);
		// Another clip is no conflict, and neither is the agent's own earlier change.
		const other = apply(human, [{ type: 'set_clip', id: 'm1', volume: 1 }], AGENT, { base: state.revision });
		apply(other, [{ type: 'set_clip', id: 'm1', volume: 0.8 }], AGENT, { base: state.revision });
	});

	test('proposals wait, preview on the timeline, and are accepted or rejected', () => {
		const state = base();
		const proposed = apply(state, [{ type: 'remove_range', from: 0, to: 1.5 }], AGENT, { propose: true, note: 'Cut the slow start' });
		assert.deepStrictEqual(proposed.project, state.project, 'a proposal changes nothing yet');
		assert.strictEqual(proposed.revision, state.revision);
		assert.strictEqual(studioProposals(proposed).length, 1);
		const second = apply(proposed, [{ type: 'add_marker', at: 4, label: 'Logo here' }, { type: 'remove_clip', id: 'm1' }], AGENT, { propose: true });
		const preview = previewStudioProposals(second, ids());
		assert.strictEqual(preview.pending.get('c1')!.kind, 'changed');
		assert.strictEqual(preview.pending.get('c1')!.note, 'Cut the slow start');
		assert.strictEqual(preview.pending.get('m1')!.kind, 'removed');
		assert.ok(preview.project.clips.some(clip => clip.id === 'm1'), 'a clip a proposal removes stays visible');
		const [first, other] = studioProposals(second);
		const accepted = acceptStudioProposal(second, first.id, STUDIO_HUMAN, ++clock, newId);
		assert.strictEqual(accepted.error, undefined);
		assert.strictEqual(studioDuration(accepted.state.project), 8.5);
		assert.strictEqual(accepted.entry!.status, 'applied');
		assert.strictEqual(accepted.entry!.acceptedBy!.kind, 'human');
		const rejected = rejectStudioProposal(accepted.state, other.id);
		assert.strictEqual(rejected.entry!.status, 'rejected');
		assert.strictEqual(studioProposals(rejected.state).length, 0);
		assert.ok(rejected.state.project.clips.some(clip => clip.id === 'm1'));
		// Accepted work undoes like any other change.
		assert.strictEqual(studioDuration(undoStudio(rejected.state, STUDIO_HUMAN, ++clock).state.project), 10);
	});

	test('a proposal that no longer fits says so', () => {
		const proposed = apply(base(), [{ type: 'set_clip', id: 'm1', volume: 0 }], AGENT, { propose: true });
		const without = apply(proposed, [{ type: 'remove_clip', id: 'm1' }]);
		const result = acceptStudioProposal(without, studioProposals(without)[0].id, STUDIO_HUMAN, ++clock, newId);
		assert.match(result.error!, /no longer fits/);
	});

	test('checkpoints restore as one undoable change', () => {
		const start = base();
		const saved = addStudioCheckpoint(start, 'Before the cut', STUDIO_HUMAN, ++clock, 'cp1');
		const cut = apply(saved, [{ type: 'remove_range', from: 2, to: 5 }, { type: 'remove_track', id: 'a1' }]);
		const restored = restoreStudioCheckpoint(cut, 'cp1', STUDIO_HUMAN, ++clock, newId);
		assert.deepStrictEqual(restored.state.project, start.project);
		assert.strictEqual(restored.entry!.note, 'Restored "Before the cut"');
		assert.deepStrictEqual(undoStudio(restored.state, STUDIO_HUMAN, ++clock).state.project, cut.project);
	});

	test('what an agent reads, and the file round trip', () => {
		const state = apply(base(), [{ type: 'split_clip', id: 'c1', at: 4, newId: 'c2' }], AGENT, { note: 'Split at the beat' });
		const view = describeStudio(state, { from: 5, to: 9 }) as { revision: number; duration: number; tracks: { id: string; clips: { id: string }[] }[]; recent: { by: string; note?: string }[] };
		assert.strictEqual(view.revision, 2);
		assert.strictEqual(view.duration, 10);
		assert.deepStrictEqual(view.tracks[0].clips.map(clip => clip.id), ['c2'], 'only the clips in the asked range');
		assert.deepStrictEqual(view.recent.map(entry => [entry.by, entry.note]), [['user', undefined], ['Editor', 'Split at the beat']]);
		assert.deepStrictEqual(parseStudioState(serializeStudioState(state)), state);
		assert.strictEqual(parseStudioState('{"volt":"studio"}'), undefined);
		assert.strictEqual(parseStudioState('not json'), undefined);
	});

	test('snapping finds clip edges and markers, else a frame', () => {
		const state = apply(base(), [{ type: 'add_marker', at: 3.3, label: 'x' }]);
		const times = studioSnapTimes(state.project);
		assert.deepStrictEqual(times, [0, 3.3, 10]);
		assert.strictEqual(studioSnap(3.25, times, 0.1, 30), 3.3);
		assert.strictEqual(studioSnap(5.01, times, 0.1, 30), 5);
	});
});
