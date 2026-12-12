/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import {
	acceptAllVideoCuts, acceptVideoCut, applyVideoEditArgs, cropPixels, describeVideoEdit, dismissAllVideoCuts, editedDuration, editedToSourceTime, EMPTY_VIDEO_EDIT, ffmpegExportArgs,
	isEmptyVideoEdit, isVideoEditToolName, IVideoEdit, IVideoEditApplyArgs, keptSegments, MAX_VIDEO_CUTS, nextKeptTime, normalizeVideoCrop, normalizeVideoEdit, parseFfmpegProgress, parseVideoEditApplyArgs,
	parseVideoRanges, pushVideoEdit, redoVideoEdit, rejectVideoCut, removedVideoRanges, removeVideoRange, restoreVideoCut, restoreVideoRange, setVideoCrop, setVideoMuted, sourceToEditedTime, splitVideoAt,
	suggestedVideoCuts, suggestVideoCuts, undoVideoEdit, VIDEO_EDIT_TOOLS, videoEditHistory, videoExportPath, videoSegments,
} from '../../../common/tools/videoEdit.js';

const D = 10;

function ranges(edit: IVideoEdit): [number, number][] {
	return removedVideoRanges(edit).map(cut => [cut.from, cut.to]);
}

function kept(edit: IVideoEdit, duration = D): [number, number][] {
	return keptSegments(edit, duration).map(segment => [segment.from, segment.to]);
}

function applyArgs(input: Record<string, unknown>): IVideoEditApplyArgs {
	const parsed = parseVideoEditApplyArgs(input);
	assert.ok(!('error' in parsed), 'error' in parsed ? parsed.error : '');
	return parsed;
}

function exportArgs(edit: IVideoEdit, facts = { duration: D, width: 640, height: 360, hasAudio: true }): readonly string[] {
	const result = ffmpegExportArgs(edit, facts, '/in/a b.mp4', '/in/a b.edit.mp4');
	assert.ok(!('error' in result), 'error' in result ? result.error : '');
	return result.args;
}

suite('Volt video edit', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('removing ranges: clamped, ordered, merged when they touch', () => {
		let edit = removeVideoRange(EMPTY_VIDEO_EDIT, 2, 3, D);
		edit = removeVideoRange(edit, 6, 20, D);
		assert.deepStrictEqual(ranges(edit), [[2, 3], [6, 10]]);
		// Backwards is the same range; overlapping ones become one block.
		edit = removeVideoRange(edit, 4, 2.5, D);
		assert.deepStrictEqual(ranges(edit), [[2, 4], [6, 10]]);
		edit = removeVideoRange(edit, 4, 6, D);
		assert.deepStrictEqual(ranges(edit), [[2, 10]]);
		// Nothing of it is in the video, or it is shorter than a frame.
		assert.strictEqual(removeVideoRange(edit, 12, 14, D), edit);
		assert.strictEqual(removeVideoRange(edit, 1, 1.01, D), edit);
		assert.deepStrictEqual(kept(edit), [[0, 2]]);
		assert.strictEqual(editedDuration(edit, D), 2);
	});

	test('restoring: a whole range, or a part out of its middle', () => {
		const edit = removeVideoRange(removeVideoRange(EMPTY_VIDEO_EDIT, 1, 2, D), 4, 8, D);
		const id = removedVideoRanges(edit)[0].id;
		assert.deepStrictEqual(ranges(restoreVideoCut(edit, id, D)), [[4, 8]]);
		assert.strictEqual(restoreVideoCut(edit, 'nope', D), edit);
		const holed = restoreVideoRange(edit, 5, 6, D);
		assert.deepStrictEqual(ranges(holed), [[1, 2], [4, 5], [6, 8]]);
		assert.strictEqual(new Set(holed.cuts.map(cut => cut.id)).size, 3);
		assert.deepStrictEqual(ranges(restoreVideoRange(edit, 0, 5, D)), [[5, 8]]);
		assert.deepStrictEqual(ranges(restoreVideoRange(edit, 0, D, D)), []);
	});

	test('suggestions: shown until the user takes or drops them', () => {
		let edit = removeVideoRange(EMPTY_VIDEO_EDIT, 0, 1, D);
		edit = suggestVideoCuts(edit, [{ from: 2, to: 3, reason: '  dead   air ' }, { from: 5, to: 5 }, { from: 8, to: 30, reason: 'x'.repeat(400) }], D);
		const suggested = suggestedVideoCuts(edit);
		assert.deepStrictEqual(suggested.map(cut => [cut.from, cut.to, cut.source, cut.state]), [[2, 3, 'agent', 'suggested'], [8, 10, 'agent', 'suggested']]);
		assert.strictEqual(suggested[0].reason, 'dead air');
		assert.strictEqual(suggested[1].reason!.length, 160);
		// A suggestion is not a cut yet.
		assert.deepStrictEqual(kept(edit), [[1, 10]]);
		const taken = acceptVideoCut(edit, suggested[0].id, D);
		assert.deepStrictEqual(ranges(taken), [[0, 1], [2, 3]]);
		assert.strictEqual(removedVideoRanges(taken)[1].source, 'agent');
		assert.strictEqual(suggestedVideoCuts(taken).length, 1);
		const dropped = rejectVideoCut(edit, suggested[0].id, D);
		assert.deepStrictEqual(suggestedVideoCuts(dropped).map(cut => cut.from), [8]);
		assert.deepStrictEqual(ranges(dropped), [[0, 1]]);
		// Only a suggestion can be accepted or rejected.
		assert.strictEqual(acceptVideoCut(edit, removedVideoRanges(edit)[0].id, D), edit);
		assert.strictEqual(rejectVideoCut(edit, removedVideoRanges(edit)[0].id, D), edit);
		assert.deepStrictEqual(ranges(acceptAllVideoCuts(edit, D)), [[0, 1], [2, 3], [8, 10]]);
		assert.deepStrictEqual(dismissAllVideoCuts(edit, D).cuts.length, 1);
	});

	test('new suggestions replace the agent\'s undecided ones, and keep what the user decided', () => {
		let edit = suggestVideoCuts(EMPTY_VIDEO_EDIT, [{ from: 1, to: 2 }, { from: 3, to: 4 }], D);
		edit = acceptVideoCut(edit, suggestedVideoCuts(edit)[0].id, D);
		edit = suggestVideoCuts(edit, [{ from: 6, to: 7, reason: 'repeat' }], D);
		assert.deepStrictEqual(ranges(edit), [[1, 2]]);
		assert.deepStrictEqual(suggestedVideoCuts(edit).map(cut => [cut.from, cut.to]), [[6, 7]]);
		assert.strictEqual(new Set(edit.cuts.map(cut => cut.id)).size, edit.cuts.length);
		// Removing over a suggestion takes it.
		assert.strictEqual(suggestedVideoCuts(removeVideoRange(edit, 5.5, 7.5, D)).length, 0);
	});

	test('splits make selectable parts, and go with the video they were in', () => {
		let edit = splitVideoAt(EMPTY_VIDEO_EDIT, 4, D);
		edit = splitVideoAt(edit, 7, D);
		assert.deepStrictEqual(videoSegments(edit, D).map(segment => [segment.from, segment.to]), [[0, 4], [4, 7], [7, 10]]);
		// At an edge, or twice at the same place: nothing.
		assert.strictEqual(splitVideoAt(edit, 0, D), edit);
		assert.strictEqual(splitVideoAt(edit, 10, D), edit);
		assert.deepStrictEqual(splitVideoAt(edit, 4, D).splits, [4, 7]);
		// Deleting the middle part: its edges are the cut's now.
		const cut = removeVideoRange(edit, 4, 7, D);
		assert.deepStrictEqual(cut.splits, undefined);
		assert.deepStrictEqual(videoSegments(cut, D).map(segment => [segment.from, segment.to]), [[0, 4], [7, 10]]);
		// No split inside removed video.
		assert.strictEqual(splitVideoAt(cut, 5, D), cut);
		// A split does not change the result.
		assert.deepStrictEqual(kept(edit), [[0, 10]]);
	});

	test('source time and edited time', () => {
		const edit = removeVideoRange(removeVideoRange(EMPTY_VIDEO_EDIT, 2, 4, D), 6, 7, D);
		assert.deepStrictEqual(kept(edit), [[0, 2], [4, 6], [7, 10]]);
		assert.strictEqual(editedDuration(edit, D), 7);
		assert.strictEqual(sourceToEditedTime(edit, D, 1), 1);
		assert.strictEqual(sourceToEditedTime(edit, D, 3), 2);
		assert.strictEqual(sourceToEditedTime(edit, D, 5), 3);
		assert.strictEqual(sourceToEditedTime(edit, D, 10), 7);
		assert.strictEqual(editedToSourceTime(edit, D, 1), 1);
		assert.strictEqual(editedToSourceTime(edit, D, 3), 5);
		assert.strictEqual(editedToSourceTime(edit, D, 4.5), 7.5);
		assert.strictEqual(editedToSourceTime(edit, D, 99), 10);
		for (const time of [0.5, 1.9, 4.2, 5.5, 8]) {
			assert.strictEqual(editedToSourceTime(edit, D, sourceToEditedTime(edit, D, time)), time);
		}
		assert.strictEqual(sourceToEditedTime(EMPTY_VIDEO_EDIT, D, 6.5), 6.5);
	});

	test('playback skips what is removed', () => {
		const edit = removeVideoRange(removeVideoRange(EMPTY_VIDEO_EDIT, 0, 1, D), 4, 6, D);
		assert.strictEqual(nextKeptTime(edit, D, 0), 1);
		assert.strictEqual(nextKeptTime(edit, D, 2), 2);
		assert.strictEqual(nextKeptTime(edit, D, 4), 6);
		assert.strictEqual(nextKeptTime(edit, D, 5.2), 6);
		assert.strictEqual(nextKeptTime(edit, D, 9.5), 9.5);
		assert.strictEqual(nextKeptTime(edit, D, 10), undefined);
		const tail = removeVideoRange(EMPTY_VIDEO_EDIT, 8, 10, D);
		assert.strictEqual(nextKeptTime(tail, D, 8), undefined);
		assert.strictEqual(nextKeptTime(removeVideoRange(EMPTY_VIDEO_EDIT, 0, 10, D), D, 3), undefined);
	});

	test('undo and redo', () => {
		const a = removeVideoRange(EMPTY_VIDEO_EDIT, 1, 2, D);
		const b = removeVideoRange(a, 5, 6, D);
		let history = pushVideoEdit(pushVideoEdit(videoEditHistory(EMPTY_VIDEO_EDIT), a), b);
		assert.strictEqual(pushVideoEdit(history, { ...b }), history, 'the same edit again is not a step');
		history = undoVideoEdit(history);
		assert.strictEqual(history.present, a);
		history = undoVideoEdit(history);
		assert.strictEqual(history.present, EMPTY_VIDEO_EDIT);
		assert.strictEqual(undoVideoEdit(history), history);
		history = redoVideoEdit(history);
		assert.strictEqual(history.present, a);
		// A new change forgets what was undone.
		const c = setVideoMuted(a, true);
		history = pushVideoEdit(history, c);
		assert.strictEqual(redoVideoEdit(history), history);
		assert.strictEqual(undoVideoEdit(history).present, a);
	});

	test('an edit from storage or an agent is made safe', () => {
		const cuts = Array.from({ length: 260 }, (_, index) => ({ from: index * 2, to: index * 2 + 1 }));
		const many = normalizeVideoEdit({ cuts }, 0);
		assert.strictEqual(many.cuts.length, MAX_VIDEO_CUTS);
		const edit = normalizeVideoEdit({
			cuts: [{ id: 'a', from: 8, to: 99, state: 'removed' }, { id: 'a', from: -3, to: 1, source: 'agent', state: 'suggested', reason: 7 }, { from: 'x', to: 2 }, { from: 3, to: 3 }, null, { from: 5, to: 4 }],
			splits: [2, 2, 9, 'x', 50],
			crop: { x: 0.5, y: 0, w: 0.9, h: 1 },
			muted: 'yes',
		}, D);
		assert.deepStrictEqual(edit.cuts.map(cut => [cut.from, cut.to, cut.source, cut.state]), [[0, 1, 'agent', 'suggested'], [4, 5, 'user', 'removed'], [8, 10, 'user', 'removed']]);
		assert.strictEqual(new Set(edit.cuts.map(cut => cut.id)).size, 3);
		assert.deepStrictEqual(edit.splits, [2]);
		assert.deepStrictEqual(edit.crop, { x: 0.5, y: 0, w: 0.5, h: 1 });
		assert.strictEqual(edit.muted, undefined);
		assert.ok(isEmptyVideoEdit(normalizeVideoEdit('junk')));
		assert.ok(isEmptyVideoEdit(normalizeVideoEdit({ crop: { x: 0, y: 0, w: 1, h: 1 } })));
		assert.strictEqual(normalizeVideoCrop({ x: 0, y: 0, w: Number.NaN, h: 1 }), undefined);
		assert.strictEqual(setVideoCrop(edit, undefined).crop, undefined);
	});

	test('export: every kept part trimmed and joined, with its sound', () => {
		const edit = removeVideoRange(removeVideoRange(EMPTY_VIDEO_EDIT, 0, 1.5, D), 4, 6, D);
		const args = exportArgs(edit);
		const filter = args[args.indexOf('-filter_complex') + 1];
		assert.strictEqual(filter, [
			'[0:v:0]trim=start=1.5:end=4,setpts=PTS-STARTPTS[v0]',
			'[0:a:0]atrim=start=1.5:end=4,asetpts=PTS-STARTPTS[a0]',
			'[0:v:0]trim=start=6:end=10,setpts=PTS-STARTPTS[v1]',
			'[0:a:0]atrim=start=6:end=10,asetpts=PTS-STARTPTS[a1]',
			'[v0][a0][v1][a1]concat=n=2:v=1:a=1[vcat][aout]',
			'[vcat]scale=trunc(iw/2)*2:trunc(ih/2)*2[vout]',
		].join(';'));
		assert.deepStrictEqual(args.slice(0, 4), ['-hide_banner', '-y', '-i', '/in/a b.mp4']);
		assert.ok(args.join(' ').includes('-map [vout] -map [aout] -c:a aac -b:a 192k -c:v libx264 -crf 18 -preset veryfast -pix_fmt yuv420p -movflags +faststart'));
		assert.strictEqual(args[args.length - 1], '/in/a b.edit.mp4');
		assert.ok(!args.includes('-an'));
	});

	test('export: crop in even pixels, and no sound when muted or absent', () => {
		const cropped = setVideoCrop(EMPTY_VIDEO_EDIT, { x: 0.25, y: 0.1, w: 0.5015, h: 0.8 });
		const args = exportArgs(setVideoMuted(cropped, true));
		const filter = args[args.indexOf('-filter_complex') + 1];
		assert.strictEqual(filter, '[0:v:0]trim=start=0:end=10,setpts=PTS-STARTPTS[v0];[v0]concat=n=1:v=1:a=0[vcat];[vcat]crop=320:288:160:36[vout]');
		assert.ok(args.includes('-an'));
		assert.ok(!args.includes('[aout]'));
		const silent = exportArgs(EMPTY_VIDEO_EDIT, { duration: D, width: 640, height: 360, hasAudio: false });
		assert.ok(silent.includes('-an'));
		assert.ok(!silent.join(' ').includes('atrim'));
		// A crop at the edge stays inside an odd-sized picture.
		assert.deepStrictEqual(cropPixels({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 641, 361), { w: 320, h: 180, x: 321, y: 181 });
		assert.deepStrictEqual(cropPixels({ x: 0, y: 0, w: 1, h: 1 }, 641, 361), { w: 640, h: 360, x: 0, y: 0 });
	});

	test('export: nothing left, or no length, is an error', () => {
		const all = ffmpegExportArgs(removeVideoRange(EMPTY_VIDEO_EDIT, 0, D, D), { duration: D, width: 640, height: 360, hasAudio: true }, 'a.mp4', 'b.mp4');
		assert.ok('error' in all);
		assert.ok('error' in ffmpegExportArgs(EMPTY_VIDEO_EDIT, { duration: 0, width: 640, height: 360, hasAudio: true }, 'a.mp4', 'b.mp4'));
	});

	test('the export never takes the source\'s name', () => {
		assert.strictEqual(videoExportPath('/v/my clip.mov'), '/v/my clip.edit.mp4');
		assert.strictEqual(videoExportPath('/v/my clip.mov', 3), '/v/my clip.edit-3.mp4');
		assert.strictEqual(videoExportPath('/v/a.mp4'), '/v/a.edit.mp4');
		// An export of an export does not stack suffixes.
		assert.strictEqual(videoExportPath('/v/a.edit.mp4', 2), '/v/a.edit-2.mp4');
		assert.strictEqual(videoExportPath('/v/a.edit-2.mp4'), '/v/a.edit.mp4');
		assert.strictEqual(videoExportPath('C:\\v\\a.mp4'), 'C:\\v\\a.edit.mp4');
		assert.strictEqual(videoExportPath('a.webm'), 'a.edit.mp4');
	});

	test('ffmpeg progress', () => {
		assert.strictEqual(parseFfmpegProgress('frame=1\n'), undefined);
		assert.deepStrictEqual(parseFfmpegProgress('out_time_us=1500000\nprogress=continue\nout_time_us=3250000\nout_time_ms=3250000\nprogress=continue\n'), { seconds: 3.25, done: false });
		assert.deepStrictEqual(parseFfmpegProgress('out_time_us=4000000\nprogress=end\n'), { seconds: 4, done: true });
	});

	test('the agents\' tools: ranges and timestamps', () => {
		assert.deepStrictEqual(VIDEO_EDIT_TOOLS.map(tool => tool.name), ['video_suggest_cuts', 'video_edit_read', 'video_edit_apply']);
		assert.ok(isVideoEditToolName('video_edit_apply'));
		assert.ok(!isVideoEditToolName('media_inspect'));
		assert.deepStrictEqual(parseVideoRanges([{ from: '0:05', to: '12.5s', reason: 'dead air' }, { start: 20, end: '1:02' }], 'cuts', 100), [{ from: 5, to: 12.5, reason: 'dead air' }, { from: 20, to: 62 }]);
		assert.deepStrictEqual(parseVideoRanges(undefined, 'cuts', 100), []);
		for (const bad of [{}, [{ from: 1 }], [{ from: 'soon', to: 3 }], [{ from: 5, to: 5 }], [null], new Array(101).fill({ from: 1, to: 2 })]) {
			const parsed = parseVideoRanges(bad, 'cuts', 100);
			assert.ok('error' in parsed, JSON.stringify(bad).slice(0, 40));
		}
	});

	test('video_edit_apply: what one call changes', () => {
		const start = removeVideoRange(EMPTY_VIDEO_EDIT, 5, 8, D);
		const edit = applyVideoEditArgs(start, applyArgs({ remove: [{ from: 0, to: '0:03', reason: 'slow start' }], restore: [{ from: 6, to: 8 }], crop: { x: 0.3418, y: 0, w: 0.3164, h: 1 }, muted: true }), D);
		assert.deepStrictEqual(ranges(edit), [[0, 3], [5, 6]]);
		assert.strictEqual(removedVideoRanges(edit)[0].source, 'agent');
		assert.strictEqual(removedVideoRanges(edit)[0].reason, 'slow start');
		assert.deepStrictEqual(edit.crop, { x: 0.3418, y: 0, w: 0.3164, h: 1 });
		assert.strictEqual(edit.muted, true);
		const cleared = applyVideoEditArgs(edit, applyArgs({ crop: null, muted: false }), D);
		assert.strictEqual(cleared.crop, undefined);
		assert.strictEqual(cleared.muted, undefined);
		assert.deepStrictEqual(ranges(cleared), [[0, 3], [5, 6]]);
		assert.strictEqual(applyArgs({ export: true }).export, true);
		assert.strictEqual(applyArgs({ crop: { x: 0, y: 0, w: 1, h: 1 } }).crop, null);
		for (const bad of [{}, { crop: { x: 0, y: 0, w: 2, h: 1 } }, { crop: 'wide' }, { remove: 'all' }, { restore: [{ from: 3, to: 1 }] }]) {
			assert.ok('error' in parseVideoEditApplyArgs(bad), JSON.stringify(bad));
		}
	});

	test('video_edit_read says what is cut and what is left', () => {
		let edit = removeVideoRange(EMPTY_VIDEO_EDIT, 0, 1.5, D, 'agent', 'slow start');
		edit = suggestVideoCuts(edit, [{ from: 4, to: 5, reason: 'cough' }], D);
		edit = setVideoCrop(edit, { x: 0.25, y: 0, w: 0.5, h: 1 });
		const text = describeVideoEdit('/v/a.mp4', edit, { duration: D, width: 640, height: 360 });
		assert.ok(text.startsWith('/v/a.mp4: source 10 s (0:10.0), result 8.5 s.'));
		assert.ok(text.includes('- 0-1.5 s (0:00.0 to 0:01.5), by an agent: slow start'));
		assert.ok(text.includes('Suggested, not decided by the user yet (1):\n- 4-5 s (0:04.0 to 0:05.0): cough'));
		assert.ok(text.includes('(320x360 px at 160,0 of 640x360)'));
		assert.ok(text.includes('Sound: as in the source.'));
		assert.ok(text.endsWith('Kept segments of the source, in order (seconds): 1.5-10.'));
		assert.ok(describeVideoEdit('a.mp4', EMPTY_VIDEO_EDIT, { duration: D, width: 0, height: 0 }).includes('Nothing is removed.'));
	});
});
