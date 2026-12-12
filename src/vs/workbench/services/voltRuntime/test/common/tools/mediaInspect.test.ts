/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { INSPECT_MEDIA } from '../../../common/harness/contextPack.js';
import { classifyIntent } from '../../../common/harness/intent.js';
import {
	describePdfFacts, describeVideoFacts, evenPages, evenTimestamps, ffprobeScript, formatMediaSize, formatMediaTimestamp, frameFileName, IMediaInspectArgs, isMediaInspectToolName,
	MAX_MEDIA_COUNT, MAX_SHEET_WIDTH, MEDIA_INSPECT_TOOLS, mediaKindOf, missingBinaryMessage, pageFileName, parseFfprobe, parseFrameRate, parseMediaInspectArgs, parseMediaScriptOutput,
	parseMediaTimestamp, parsePdfInfo, pdfPagesScript, planPdfPages, planVideoFrames, sheetCellWidth, sheetGrid, shellQuote, videoFramesScript,
	addMediaSeen, audioAnalysisScript, describeAudioAnalysis, describeMediaSeen, describeSceneCuts, IMediaCacheEntry, IMediaSeen, isAudioMediaPath, loudnessSegments, mediaCacheKey, mergeMediaRanges,
	normalizeMediaArgs, parseAudioAnalysis, parseFfprobeAudio, parseMediaCache, parseSceneCuts, rememberMedia, sceneCutsScript, shotStarts,
} from '../../../common/tools/mediaInspect.js';

function args(input: Record<string, unknown>): IMediaInspectArgs {
	const parsed = parseMediaInspectArgs({ path: 'out/reel.mp4', ...input });
	assert.ok(!('error' in parsed), 'error' in parsed ? parsed.error : '');
	return parsed;
}

function argsError(input: Record<string, unknown>): string {
	const parsed = parseMediaInspectArgs(input);
	assert.ok('error' in parsed, 'expected an error');
	return parsed.error;
}

function times(input: Record<string, unknown>, duration: number): readonly number[] {
	const plan = planVideoFrames(args(input), duration);
	assert.ok(!('error' in plan), 'error' in plan ? plan.error : '');
	return plan.times;
}

function pages(input: Record<string, unknown>, count: number): readonly number[] {
	const plan = planPdfPages(args(input), count);
	assert.ok(!('error' in plan), 'error' in plan ? plan.error : '');
	return plan.pages;
}

const PROBE = JSON.stringify({
	streams: [
		{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080, avg_frame_rate: '30000/1001', r_frame_rate: '30/1', nb_frames: '90', duration: '3.003' },
		{ codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
	],
	format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', format_long_name: 'QuickTime / MOV', duration: '3.003000', size: '1468006', bit_rate: '3910000' },
});

suite('Volt media_inspect', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('one tool, with a path', () => {
		assert.deepStrictEqual(MEDIA_INSPECT_TOOLS.map(tool => tool.name), ['media_inspect']);
		assert.ok(isMediaInspectToolName('media_inspect'));
		assert.ok(!isMediaInspectToolName('image_inspect'));
		assert.deepStrictEqual((MEDIA_INSPECT_TOOLS[0].inputSchema as { required: string[] }).required, ['path']);
	});

	test('what a file is, by extension', () => {
		assert.strictEqual(mediaKindOf('/tmp/a b/reel.MP4'), 'video');
		assert.strictEqual(mediaKindOf('clip.mov'), 'video');
		assert.strictEqual(mediaKindOf('loop.gif'), 'video');
		assert.strictEqual(mediaKindOf('deck.pdf'), 'pdf');
		assert.strictEqual(mediaKindOf('shot.png'), 'image');
		assert.strictEqual(mediaKindOf('photo.HEIC'), 'image');
		assert.strictEqual(mediaKindOf('notes.txt'), undefined);
		assert.strictEqual(mediaKindOf('Makefile'), undefined);
	});

	test('timestamps as people write them', () => {
		assert.strictEqual(parseMediaTimestamp('0:05'), 5);
		assert.strictEqual(parseMediaTimestamp('1:02:03.5'), 3723.5);
		assert.strictEqual(parseMediaTimestamp('12.5s'), 12.5);
		assert.strictEqual(parseMediaTimestamp('1m30s'), 90);
		assert.strictEqual(parseMediaTimestamp('2 min'), 120);
		assert.strictEqual(parseMediaTimestamp('90'), 90);
		assert.strictEqual(parseMediaTimestamp('500ms'), 0.5);
		assert.strictEqual(parseMediaTimestamp(7.25), 7.25);
		assert.strictEqual(parseMediaTimestamp('0'), 0);
		assert.strictEqual(parseMediaTimestamp('soon'), undefined);
		assert.strictEqual(parseMediaTimestamp(''), undefined);
		assert.strictEqual(parseMediaTimestamp(-1), undefined);
		assert.strictEqual(parseMediaTimestamp(null), undefined);
	});

	test('timestamps as the result writes them', () => {
		assert.strictEqual(formatMediaTimestamp(0), '0:00.0');
		assert.strictEqual(formatMediaTimestamp(5), '0:05.0');
		assert.strictEqual(formatMediaTimestamp(12.44), '0:12.4');
		assert.strictEqual(formatMediaTimestamp(59.96), '1:00.0');
		assert.strictEqual(formatMediaTimestamp(3723.5), '1:02:03.5');
	});

	test('even spacing takes the middle of each part', () => {
		assert.deepStrictEqual(evenTimestamps(4, 0, 8), [1, 3, 5, 7]);
		assert.deepStrictEqual(evenTimestamps(1, 0, 10), [5]);
		assert.deepStrictEqual(evenTimestamps(2, 10, 20), [12.5, 17.5]);
		assert.deepStrictEqual(evenPages(3, 1, 9), [1, 5, 9]);
		assert.deepStrictEqual(evenPages(6, 1, 3), [1, 2, 3]);
		assert.deepStrictEqual(evenPages(1, 4, 9), [4]);
		assert.deepStrictEqual(evenPages(4, 5, 4), []);
	});

	test('arguments: defaults, limits and what is refused', () => {
		assert.deepStrictEqual(args({}), { path: 'out/reel.mp4', at: undefined, count: 6, from: undefined, to: undefined, width: 512 });
		assert.strictEqual(args({ count: 99 }).count, MAX_MEDIA_COUNT);
		assert.strictEqual(args({ count: '3' }).count, 3);
		assert.strictEqual(args({ width: 10 }).width, 64);
		assert.strictEqual(args({ width: 9000 }).width, 2048);
		assert.deepStrictEqual(args({ at: '0:05' }).at, ['0:05']);
		assert.strictEqual(args({ at: [] }).at, undefined);
		assert.match(argsError({}), /path/);
		assert.match(argsError({ path: 'a.mp4', count: 0 }), /count/);
		assert.match(argsError({ path: 'a.mp4', width: 'wide' }), /width/);
		assert.match(argsError({ path: 'a.mp4', at: new Array(17).fill(1) }), /at most 16/);
	});

	test('frames of a video: spread, a part of it, or the times asked for', () => {
		assert.deepStrictEqual(times({ count: 3 }, 6), [1, 3, 5]);
		assert.deepStrictEqual(times({ count: 2, from: '0:02', to: '4s' }, 6), [2.5, 3.5]);
		assert.deepStrictEqual(times({ at: ['0:01', 2.5, '4s'] }, 6), [1, 2.5, 4]);
		// Past the end: the last frame, and a note saying so.
		const late = planVideoFrames(args({ at: ['0:09'] }), 6);
		assert.ok(!('error' in late));
		assert.deepStrictEqual(late.times, [5.95]);
		assert.strictEqual(late.notes.length, 1);
		// A range that ends past the video stops at its end.
		assert.deepStrictEqual(times({ count: 2, from: 4, to: 60 }, 6), [4.5, 5.5]);
		// Length unknown: one frame unless the agent names a range.
		assert.deepStrictEqual(times({}, 0), [0]);
		assert.deepStrictEqual(times({ count: 2, to: 4 }, 0), [1, 3]);
		const backwards = planVideoFrames(args({ from: '0:05', to: '0:02' }), 6);
		assert.ok('error' in backwards);
		const junk = planVideoFrames(args({ at: ['later'] }), 6);
		assert.ok('error' in junk && /later/.test(junk.error));
	});

	test('pages of a PDF', () => {
		assert.deepStrictEqual(pages({}, 3), [1, 2, 3]);
		assert.deepStrictEqual(pages({ count: 4 }, 100), [1, 34, 67, 100]);
		assert.deepStrictEqual(pages({ at: [2, 'page 5', 'p7', 2] }, 10), [2, 5, 7]);
		assert.deepStrictEqual(pages({ from: 3, to: 5 }, 10), [3, 4, 5]);
		assert.deepStrictEqual(pages({ from: 8, to: 40, count: 2 }, 10), [8, 10]);
		const beyond = planPdfPages(args({ at: [2, 12] }), 10);
		assert.ok(!('error' in beyond));
		assert.deepStrictEqual(beyond.pages, [2]);
		assert.strictEqual(beyond.notes.length, 1);
		assert.ok('error' in planPdfPages(args({ at: [12] }), 10));
		assert.ok('error' in planPdfPages(args({ at: ['0:05'] }), 10));
		assert.ok('error' in planPdfPages(args({ from: 6, to: 2 }), 10));
	});

	test('ffprobe output: the facts of a video', () => {
		const facts = parseFfprobe(PROBE);
		assert.ok(facts);
		assert.strictEqual(facts.duration, 3.003);
		assert.strictEqual(facts.width, 1920);
		assert.strictEqual(facts.height, 1080);
		assert.strictEqual(facts.fps, 29.97);
		assert.strictEqual(facts.codec, 'h264');
		assert.strictEqual(facts.frames, 90);
		assert.deepStrictEqual(facts.audio, { codec: 'aac', channels: 2, sampleRate: 48000 });
		assert.strictEqual(facts.sizeBytes, 1468006);
		assert.strictEqual(describeVideoFacts(facts), '0:03.0 long (3 s), 1920x1080, 29.97 fps (90 frames), h264 yuv420p, audio aac stereo 48000 Hz, 1.4 MB, 3910 kb/s, QuickTime / MOV');
	});

	test('ffprobe output: a turned phone clip, no audio, and junk', () => {
		const portrait = parseFfprobe(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, avg_frame_rate: '60/1', side_data_list: [{ rotation: -90 }] }], format: { duration: '2' } }));
		assert.ok(portrait);
		assert.strictEqual(portrait.width, 1080);
		assert.strictEqual(portrait.height, 1920);
		assert.strictEqual(portrait.rotation, 270);
		assert.strictEqual(portrait.audio, undefined);
		assert.ok(describeVideoFacts(portrait).includes('no audio'));
		// A cover image in an audio file is not the video.
		const cover = parseFfprobe(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 500, height: 500, disposition: { attached_pic: 1 } }, { codec_type: 'video', codec_name: 'vp9', width: 640, height: 360 }] }));
		assert.strictEqual(cover?.codec, 'vp9');
		assert.strictEqual(parseFfprobe('not json'), undefined);
		assert.strictEqual(parseFfprobe(JSON.stringify({ streams: [{ codec_type: 'audio' }] })), undefined);
		assert.strictEqual(parseFrameRate('0/0'), undefined);
		assert.strictEqual(parseFrameRate('25'), 25);
	});

	test('pdfinfo output', () => {
		const facts = parsePdfInfo(['Title:          Q3 Report', 'Producer:       Skia/PDF m120', 'Encrypted:      no', 'Pages:          12', 'Page size:      612 x 792 pts (letter)', 'Page rot:       0'].join('\n'));
		assert.ok(facts);
		assert.strictEqual(facts.pages, 12);
		assert.strictEqual(facts.pageSize, '612 x 792 pts (letter)');
		assert.strictEqual(Math.round(facts.aspect! * 1000), 773);
		assert.strictEqual(describePdfFacts(facts, 2048), '12 pages, page size 612 x 792 pts (letter), title "Q3 Report", made with Skia/PDF m120, 2 KB');
		assert.strictEqual(parsePdfInfo('Pages: 1')?.pages, 1);
		// Spotlight has not indexed the file: no page count.
		assert.strictEqual(parsePdfInfo('Pages: (null)'), undefined);
		assert.strictEqual(parsePdfInfo(''), undefined);
	});

	test('sizes', () => {
		assert.strictEqual(formatMediaSize(512), '512 bytes');
		assert.strictEqual(formatMediaSize(46964), '45.9 KB');
		assert.strictEqual(formatMediaSize(250 * 1024 * 1024), '250 MB');
	});

	test('the contact sheet stays within its width', () => {
		assert.deepStrictEqual(sheetGrid(1), { columns: 1, rows: 1 });
		assert.deepStrictEqual(sheetGrid(4), { columns: 2, rows: 2 });
		assert.deepStrictEqual(sheetGrid(6), { columns: 3, rows: 2 });
		assert.deepStrictEqual(sheetGrid(16), { columns: 4, rows: 4 });
		assert.strictEqual(sheetCellWidth(6, 512), 512);
		assert.strictEqual(sheetCellWidth(16, 2048), 512);
		for (let count = 1; count <= MAX_MEDIA_COUNT; count++) {
			assert.ok(sheetCellWidth(count, 2048) * sheetGrid(count).columns <= MAX_SHEET_WIDTH);
		}
	});

	test('paths are one shell word, whatever is in them', () => {
		assert.strictEqual(shellQuote('/tmp/a b.mp4'), `'/tmp/a b.mp4'`);
		assert.strictEqual(shellQuote(`it's; rm -rf ~`), `'it'\\''s; rm -rf ~'`);
		assert.ok(ffprobeScript('/tmp/$(whoami).mp4').includes(`'/tmp/$(whoami).mp4'`));
		const script = videoFramesScript({ id: 'ab/../c d', path: `/tmp/it's.mp4`, times: [0.5, 61.25], width: 512 });
		assert.ok(script.includes(`src='/tmp/it'\\''s.mp4'`));
		// The folder name is made of safe characters only.
		assert.ok(script.includes('/volt-media/abcd"'));
		assert.ok(script.includes('grab 0.500 frame-01-0.50s.jpg'));
		assert.ok(script.includes('grab 61.250 frame-02-61.25s.jpg'));
		// drawtext reads ":" as its own separator: the label's are escaped.
		assert.ok(script.includes(`text='\\''1\\:01.3'\\''`));
		assert.ok(script.includes('tile=2x1'));
	});

	test('a PDF script draws each page and falls back to Quick Look', () => {
		const script = pdfPagesScript({ id: 'x1', path: '/tmp/deck.pdf', pages: [1, 12], width: 800, aspect: 16 / 9 });
		assert.ok(script.includes('pdftoppm -jpeg -scale-to 800 -f 12 -l 12 -singlefile "$src" "$out/page-0012"'));
		assert.ok(script.includes('scale=800:450:force_original_aspect_ratio=decrease'));
		assert.ok(script.includes('qlmanage -t -s 800'));
		assert.strictEqual(frameFileName(0, 5), 'frame-01-5.00s.jpg');
		assert.strictEqual(pageFileName(3), 'page-0003.jpg');
	});

	test('what a script printed', () => {
		const result = parseMediaScriptOutput(['VOLT_MEDIA_OUT=/tmp/volt-media/x1', 'noise', 'VOLT_MEDIA_FILE=/tmp/volt-media/x1/frame-01-0.50s.jpg', 'VOLT_MEDIA_FILE=/tmp/volt-media/x1/sheet.jpg', 'VOLT_MEDIA_FACT=Width=640', ''].join('\n'));
		assert.strictEqual(result.out, '/tmp/volt-media/x1');
		assert.deepStrictEqual(result.files, ['/tmp/volt-media/x1/frame-01-0.50s.jpg', '/tmp/volt-media/x1/sheet.jpg']);
		assert.strictEqual(result.missing, undefined);
		assert.strictEqual(result.facts.get('Width'), '640');
		assert.strictEqual(parseMediaScriptOutput('VOLT_MEDIA_MISSING ffmpeg\n').missing, 'ffmpeg');
	});

	test('a request about a video or a PDF gets the hint, others do not', () => {
		for (const text of ['trim the first 5 seconds of this clip', 'make a 20s reel from these shots', 'export the report as a PDF', 'why is out/final.mp4 black at the end', 'check the final render']) {
			assert.strictEqual(classifyIntent(text, 'agent').wantsMedia, true, text);
		}
		for (const text of ['fix the failing test', 'why does this component render twice', 'move the button to the left']) {
			assert.strictEqual(classifyIntent(text, 'agent').wantsMedia, undefined, text);
		}
		assert.ok(INSPECT_MEDIA.includes('media_inspect'));
	});

	test('the cache key: one question asked in different words is one key; a file written again is another', () => {
		const args = (raw: Record<string, unknown>) => normalizeMediaArgs(parseMediaInspectArgs({ path: 'a.mp4', ...raw }) as IMediaInspectArgs);
		assert.strictEqual(args({ from: '0:05', to: '12.5s' }), args({ from: 5, to: 12.5, count: 6, width: 512 }));
		assert.strictEqual(args({ from: '0:05', to: '12.5s' }), 'count=6;from=5;to=12.5;width=512');
		assert.strictEqual(args({ at: ['0:05', '1m'], count: 3, from: 2 }), args({ at: [5, 60] }), '`count` and `from` say nothing next to `at`');
		assert.strictEqual(args({ at: ['p3'] }), 'at=p3;from=;to=;width=512');
		assert.notStrictEqual(args({}), args({ audio: true }));
		assert.notStrictEqual(args({ scenes: true }), args({ audio: true }));
		assert.notStrictEqual(args({}), args({ width: 800 }));
		assert.strictEqual(mediaCacheKey('/v/a.mp4', 1700000000123.4, 99, 'count=6'), '/v/a.mp4|1700000000123|99|count=6');
		assert.notStrictEqual(mediaCacheKey('/v/a.mp4', 1, 99, 'x'), mediaCacheKey('/v/a.mp4', 2, 99, 'x'));
	});

	test('the cache keeps the newest answers and reads back only what it wrote', () => {
		const cache = new Map<string, IMediaCacheEntry>();
		for (const key of ['a', 'b', 'c']) {
			rememberMedia(cache, { key, files: [`/tmp/${key}.jpg`] }, 2);
		}
		assert.deepStrictEqual([...cache.keys()], ['b', 'c']);
		rememberMedia(cache, { key: 'b', files: [], text: 'again' }, 2);
		assert.deepStrictEqual([...cache.keys()], ['c', 'b'], 'asked again: newest');
		const stored = JSON.stringify([{ key: 'k', files: ['/tmp/s.jpg'], text: 't', image: '/tmp/s.jpg', seen: { from: 0, to: 30, frames: 6, audio: true }, duration: 30 }, { key: 1 }, 'x', { key: 'bad', files: [1] }]);
		assert.deepStrictEqual(parseMediaCache(stored), [{ key: 'k', files: ['/tmp/s.jpg'], text: 't', image: '/tmp/s.jpg', seen: { from: 0, to: 30, frames: 6, audio: true }, duration: 30 }]);
		assert.deepStrictEqual(parseMediaCache('not json'), []);
		assert.deepStrictEqual(parseMediaCache(undefined), []);
	});

	test('what a chat saw: looks listed once each, stretches joined', () => {
		let looks: IMediaSeen[] = [];
		looks = addMediaSeen(looks, { from: 0, to: 30, frames: 6 });
		looks = addMediaSeen(looks, { from: 12, to: 20, frames: 8 });
		assert.strictEqual(describeMediaSeen(looks, 30), 'Seen so far in this chat: 0:00-0:30 (overview, 6 frames), 0:12-0:20 (8 frames).');
		looks = addMediaSeen(looks, { from: 12, to: 20.01, frames: 4, audio: true });
		looks = addMediaSeen(looks, { from: 40.5, to: 65, frames: 1, scenes: true });
		assert.strictEqual(describeMediaSeen(looks, 120), 'Seen so far in this chat: 0:00-0:30 (6 frames), 0:12-0:20 (8 frames, audio), 0:40.5-1:05 (1 frame, scenes).');
		assert.strictEqual(describeMediaSeen([], 30), undefined);
		assert.deepStrictEqual(mergeMediaRanges(looks), [{ from: 0, to: 30 }, { from: 40.5, to: 65 }]);
		assert.deepStrictEqual(mergeMediaRanges([{ from: 5, to: 6 }, { from: 0, to: 2 }, { from: 2, to: 3 }, { from: 5.5, to: 9 }]), [{ from: 0, to: 3 }, { from: 5, to: 9 }]);
		for (let index = 0; index < 20; index++) {
			looks = addMediaSeen(looks, { from: 100 + index, to: 101 + index, frames: 1 });
		}
		assert.strictEqual(looks.length, 12, 'the list stays short');
	});

	test('sound as text: what ffmpeg printed about silence and loudness', () => {
		assert.strictEqual(loudnessSegments(6), 3);
		assert.strictEqual(loudnessSegments(600), 12);
		assert.strictEqual(loudnessSegments(0.5), 1);
		const script = audioAnalysisScript({ path: '/v/it\'s.mp4', from: 1, duration: 4, segments: 2 });
		assert.ok(script.includes('-ss 1.000 -t 4.000 -i \'/v/it\'\\\'\'s.mp4\' -vn'));
		assert.ok(script.includes('[0:a:0]asplit=3[w][s0][s1];[w]silencedetect=noise=-35dB:d=0.4,volumedetect[ow];[s0]atrim=start=0.000:end=2.000,volumedetect[o0];[s1]atrim=start=2.000:end=4.000,volumedetect[o1]'));
		// As ffmpeg 8 prints it: filters report last to first, the silences while it runs.
		const printed = ['silence_start: 1.020136', 'silence_end: 3.017098', 'Parsed_volumedetect_6', 'Parsed_volumedetect_6', 'mean_volume: -40.9', 'Parsed_volumedetect_6', 'max_volume: -17.7', 'Parsed_volumedetect_4', 'mean_volume: -21.1', 'Parsed_volumedetect_4', 'max_volume: -17.8', 'Parsed_volumedetect_2', 'mean_volume: -22.8', 'Parsed_volumedetect_2', 'max_volume: -17.7', 'VOLT_MEDIA_FACT=exit=0', ''].join('\n');
		const analysis = parseAudioAnalysis(printed, 1, 4, 2);
		assert.deepStrictEqual(analysis, {
			silences: [{ from: 2.02, to: 4.017 }],
			overall: { mean: -22.8, max: -17.7 },
			segments: [{ from: 1, to: 3, mean: -21.1, max: -17.8 }, { from: 3, to: 5, mean: -40.9, max: -17.7 }],
		});
		assert.strictEqual(describeAudioAnalysis(analysis!, 1, 4), [
			'Sound, 0:01-0:05: mean -22.8 dB, peak -17.7 dB.',
			'Silent (below -35 dB for 0.4 s or more): 0:02.0-0:04.0 (2 s).',
			'Loudness by part (mean/peak dB): 0:01-0:03 -21/-18, 0:03-0:05 -41/-18.',
		].join('\n'));
		// A silence still running at the end, and a part with nothing to measure.
		const open = parseAudioAnalysis('silence_start: 3.5\nParsed_volumedetect_2\nmean_volume: -30\nmax_volume: -10\n', 0, 4, 1);
		assert.deepStrictEqual(open?.silences, [{ from: 3.5, to: 4 }]);
		assert.deepStrictEqual(open?.segments, [{ from: 0, to: 4, mean: undefined, max: undefined }]);
		assert.strictEqual(parseAudioAnalysis('VOLT_MEDIA_FACT=exit=1\n', 0, 4, 1), undefined);
		assert.ok(describeAudioAnalysis({ silences: [], overall: { mean: -20, max: -3 }, segments: [] }, 0, 4).includes('No stretch is silent'));
		assert.deepStrictEqual(parseFfprobeAudio('{"streams":[{"codec_type":"audio","codec_name":"mp3"}],"format":{"duration":"20.035"}}'), { duration: 20.035, hasAudio: true });
		assert.deepStrictEqual(parseFfprobeAudio('{"streams":[{"codec_type":"video"}],"format":{"duration":"5"}}'), { duration: 5, hasAudio: false });
		assert.strictEqual(parseFfprobeAudio('nope'), undefined);
		assert.ok(isAudioMediaPath('a.MP3') && isAudioMediaPath('b.wav') && !isAudioMediaPath('c.mp4'));
	});

	test('shots: the times showinfo printed, and the first frame of each', () => {
		const script = sceneCutsScript({ path: '/v/a.mp4', from: 0, duration: undefined });
		assert.ok(script.includes('ffmpeg -hide_banner -nostats -i \'/v/a.mp4\' -an -vf \'scale=320:-2,select=\'\\\'\'gt(scene,0.35)\'\\\'\',showinfo\' -f null -'));
		assert.ok(sceneCutsScript({ path: '/v/a.mp4', from: 10, duration: 5 }).includes('-ss 10.000 -t 5.000 -i'));
		const found = parseSceneCuts('pts_time:3\npts_time:7.533333\nVOLT_MEDIA_FACT=exit=0\n', 10);
		assert.deepStrictEqual(found, { cuts: [13, 17.533], more: false });
		assert.strictEqual(describeSceneCuts(found!, 10, 20), 'Shot changes in 0:10-0:20 (2): 0:13.0, 0:17.5.');
		assert.strictEqual(describeSceneCuts({ cuts: [], more: false }, 0, 6), 'No shot change in 0:00-0:06: it is one shot.');
		assert.deepStrictEqual(shotStarts(found!.cuts, 10, 6), [10, 13, 17.533]);
		assert.deepStrictEqual(shotStarts(found!.cuts, 10, 2), [10, 13]);
		const many = parseSceneCuts(Array.from({ length: 70 }, (_, index) => `pts_time:${index + 1}`).join('\n'), 0);
		assert.strictEqual(many?.cuts.length, 60);
		assert.strictEqual(many?.more, true);
		assert.strictEqual(parseSceneCuts('VOLT_MEDIA_FACT=exit=234\n', 0), undefined);
		assert.deepStrictEqual(parseMediaInspectArgs({ path: 'a.mp4', audio: true, scenes: 'true' }), { path: 'a.mp4', at: undefined, count: 6, from: undefined, to: undefined, width: 512, audio: true, scenes: true });
	});

	test('a missing program names its package', () => {
		assert.match(missingBinaryMessage('ffprobe'), /brew install ffmpeg/);
		assert.match(missingBinaryMessage('pdftoppm'), /brew install poppler/);
		assert.match(missingBinaryMessage('pdftoppm'), /poppler-utils/);
	});
});
