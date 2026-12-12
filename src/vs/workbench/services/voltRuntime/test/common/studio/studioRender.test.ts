/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IStudioOp } from '../../../common/studio/studioOps.js';
import { createStudioProject, IStudioProject } from '../../../common/studio/studioProject.js';
import { IStudioRenderPlan, IStudioRenderSpec, studioAtempoChain, studioContactSheetPlan, studioFfmpegArgs, studioFfmpegColor, studioFilterValue, studioTempScript } from '../../../common/studio/studioRender.js';
import { applyStudioOps, createStudioState, STUDIO_HUMAN } from '../../../common/studio/studioState.js';
import { describeStudioCapabilities, isStudioToolName, STUDIO_TOOLS, studioAssetKindOf, studioExportPath, studioProjectPathFor } from '../../../common/studio/studioTools.js';

const MEDIA: IStudioOp[] = [
	{ type: 'add_asset', id: 'a', path: '/m/a.mp4', kind: 'video', duration: 6, width: 1280, height: 720, hasAudio: true },
	{ type: 'add_asset', id: 'b', path: '/m/b.mp4', kind: 'video', duration: 5, width: 640, height: 480, hasAudio: false },
	{ type: 'add_asset', id: 'logo', path: 'logo.png', kind: 'image', width: 400, height: 300 },
	{ type: 'add_asset', id: 'm', path: '/m/music.mp3', kind: 'audio', duration: 20 },
	{ type: 'add_track', id: 'v1', kind: 'video' },
	{ type: 'add_track', id: 'v2', kind: 'overlay' },
	{ type: 'add_track', id: 't1', kind: 'text' },
	{ type: 'add_track', id: 'a1', kind: 'audio' },
];

function project(ops: IStudioOp[]): IStudioProject {
	let next = 0;
	const result = applyStudioOps(createStudioState(createStudioProject('p', 'Test', { width: 1280, height: 720, fps: 30 })), [...MEDIA, ...ops], { actor: STUDIO_HUMAN, now: 1, newId: prefix => `${prefix}-${++next}` });
	assert.strictEqual(result.error, undefined);
	return result.state.project;
}

function plan(ops: IStudioOp[], request: IStudioRenderSpec = { kind: 'export' }, output = '/out/x.mp4'): IStudioRenderPlan {
	const made = studioFfmpegArgs(project(ops), request, asset => asset.path.startsWith('/') ? asset.path : `/proj/${asset.path}`, output);
	assert.ok(!('error' in made), 'error' in made ? made.error : '');
	return made;
}

function graph(made: IStudioRenderPlan): string[] {
	// A `;` inside a text is escaped, and is not the end of a chain.
	return made.args[made.args.indexOf('-filter_complex') + 1].split(/(?<!\\);/);
}

suite('Volt Studio render graph', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a single clip: canvas, the clip over it, its sound over a silent bed', () => {
		const made = plan([{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', in: 1, duration: 3 }]);
		assert.deepStrictEqual(made.args.slice(0, 6), ['-y', '-ss', '1', '-t', '3', '-i']);
		assert.deepStrictEqual(graph(made), [
			'color=c=0x000000:s=1280x720:r=30:d=3[v0]',
			'[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2[c0]',
			'[v0][c0]overlay=x=(W-w)/2+0*W:y=(H-h)/2+0*H:enable=\'gte(t,0)*lt(t,3)\':eof_action=pass[v1]',
			'[v1]format=yuv420p[vout]',
			'anullsrc=r=48000:cl=stereo,atrim=duration=3[abed]',
			'[0:a:0]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]',
			'[abed][a0]amix=inputs=2:normalize=0:duration=first[aout]',
		]);
		assert.deepStrictEqual(made.args.slice(made.args.indexOf('-map')), ['-map', '[vout]', '-map', '[aout]', '-t', '3', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '/out/x.mp4']);
		assert.deepStrictEqual({ duration: made.duration, width: made.width, height: made.height }, { duration: 3, width: 1280, height: 720 });
	});

	test('two layers: the upper one cropped, scaled, placed, turned and see-through, at its own time', () => {
		const lines = graph(plan([
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 6 },
			{ type: 'add_clip', id: 'pip', track: 'v2', asset: 'b', start: 1, in: 2, duration: 3 },
			{ type: 'set_transform', id: 'pip', x: 0.3, y: 0.25, scale: 0.35, rotate: 90, opacity: 0.5, flipH: true, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } },
			{ type: 'add_clip', id: 'lg', track: 'v2', asset: 'logo', start: 4, duration: 2 },
		]));
		assert.strictEqual(lines[3], '[1:v:0]setpts=PTS-STARTPTS,crop=floor(iw*0.5/2)*2:floor(ih*0.5/2)*2:iw*0.25:ih*0.25,scale=448:252:force_original_aspect_ratio=decrease:force_divisible_by=2,hflip,format=rgba,rotate=1.5708:ow=rotw(1.5708):oh=roth(1.5708):c=black@0,colorchannelmixer=aa=0.5,setpts=PTS+1/TB[c1]');
		assert.strictEqual(lines[4], '[v1][c1]overlay=x=(W-w)/2+0.3*W:y=(H-h)/2+0.25*H:enable=\'gte(t,1)*lt(t,4)\':eof_action=pass[v2]');
		// The image loops for as long as its clip; relative asset paths go through `assetPath`.
		const made = plan([{ type: 'add_clip', track: 'v2', asset: 'logo', start: 0, duration: 2 }]);
		assert.deepStrictEqual(made.args.slice(1, 9), ['-loop', '1', '-framerate', '30', '-t', '2', '-i', '/proj/logo.png']);
	});

	test('effects in order, fades on the clip\'s transparency, alpha kept for a see-through image', () => {
		const lines = graph(plan([
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 4 },
			{ type: 'add_effect', clip: 'c1', effect: 'blur', params: { radius: 12 } },
			{ type: 'add_effect', clip: 'c1', effect: 'brightness', params: { value: 0.2 } },
			{ type: 'add_effect', clip: 'c1', effect: 'temperature', params: { value: 0.5 } },
			{ type: 'add_effect', clip: 'c1', effect: 'grayscale' },
			{ type: 'add_effect', clip: 'c1', effect: 'vignette', params: { amount: 0.4 } },
			{ type: 'add_effect', clip: 'c1', effect: 'grain', params: { amount: 0.5 } },
			{ type: 'add_effect', clip: 'c1', effect: 'sharpen', params: { amount: 1 } },
			{ type: 'add_effect', clip: 'c1', effect: 'fadeIn', params: { seconds: 1 } },
			{ type: 'add_effect', clip: 'c1', effect: 'fadeOut', params: { seconds: 0.5 } },
			{ type: 'add_clip', id: 'lg', track: 'v2', asset: 'logo', start: 0, duration: 4 },
			{ type: 'add_effect', clip: 'lg', effect: 'vignette', params: { amount: 0.5 } },
		]));
		assert.strictEqual(lines[1], '[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,gblur=sigma=6,eq=brightness=0.2,colortemperature=temperature=5000,hue=s=0,vignette=angle=0.6283,noise=alls=30:allf=t+u,unsharp=lx=5:ly=5:la=1,format=rgba,fade=t=in:st=0:d=1:alpha=1,fade=t=out:st=3.5:d=0.5:alpha=1[c0]');
		assert.deepStrictEqual(lines.slice(3, 7), [
			'[1:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,split[c1x0p][c1x0q]',
			'[c1x0q]alphaextract[c1x0a]',
			'[c1x0p]vignette=angle=0.7854[c1x0c]',
			'[c1x0c][c1x0a]alphamerge[c1]',
		]);
	});

	test('a text clip: one drawtext per line, escaped, sized by the frame, boxes under the words', () => {
		const lines = graph(plan([
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 6 },
			{ type: 'add_clip', id: 'ti', track: 't1', text: 'It\'s 50%: [a], b; c\\', start: 0.5, duration: 4 },
			{ type: 'set_text', id: 'ti', size: 0.1, color: '#fa0', background: '#202060' },
			{ type: 'set_transform', id: 'ti', y: -0.35, opacity: 0.8 },
			{ type: 'add_effect', clip: 'ti', effect: 'fadeIn', params: { seconds: 1 } },
		]));
		const common = 'expansion=none:fontsize=72:y_align=font:alpha=\'max(0,min(1,(t-(0.5))/1))\':enable=\'gte(t,0.5)*lt(t,4.5)\'';
		const text = 'drawtext=text=It\\\\\\\'s 50%\\\\: \\[a\\]\\, b\\; c\\\\\\\\';
		assert.strictEqual(lines[3], `[v1]${text}:${common}:fontcolor=0xffaa00@0:box=1:boxcolor=0x202060@0.8:boxborderw=22:x=w/2+0*w-text_w/2:y=(h-86)/2+-0.35*h+0,${text}:${common}:fontcolor=0xffaa00@0.8:x=w/2+0*w-text_w/2:y=(h-86)/2+-0.35*h+0[v2]`);
		const two = graph(plan([{ type: 'add_clip', id: 'ti', track: 't1', text: 'One\nTwo longer', duration: 2 }, { type: 'set_text', id: 'ti', align: 'left', bold: true }]));
		assert.strictEqual(two[1], '[v0]drawtext=text=One:expansion=none:fontsize=58:y_align=font:enable=\'gte(t,0)*lt(t,2)\':fontcolor=0xffffff:borderw=2:bordercolor=0xffffff:x=w/2+0*w-145:y=(h-140)/2+0*h+0,drawtext=text=Two longer:expansion=none:fontsize=58:y_align=font:enable=\'gte(t,0)*lt(t,2)\':fontcolor=0xffffff:borderw=2:bordercolor=0xffffff:x=w/2+0*w-145:y=(h-140)/2+0*h+70[v1]');
		assert.strictEqual(studioFilterValue('a:b,c\'d'), 'a\\\\:b\\,c\\\\\\\'d');
		assert.strictEqual(studioFfmpegColor('#FFF', 'white'), '0xffffff');
		assert.strictEqual(studioFfmpegColor('Red', 'white'), 'red');
		assert.strictEqual(studioFfmpegColor('url(x)', 'white'), 'white');
	});

	test('speed 2 with sound: twice the source, setpts and atempo; volume, fades and the delay to its start', () => {
		const made = plan([
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', start: 2, in: 1, duration: 4 },
			{ type: 'set_clip', id: 'c1', speed: 2, volume: 0.5, audioFadeIn: 0.5, audioFadeOut: 1 },
		]);
		assert.deepStrictEqual(made.args.slice(1, 6), ['-ss', '1', '-t', '4', '-i']);
		const lines = graph(made);
		assert.strictEqual(lines[1], '[0:v:0]setpts=(PTS-STARTPTS)/2,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setpts=PTS+2/TB[c0]');
		assert.strictEqual(lines[5], '[0:a:0]asetpts=PTS-STARTPTS,atempo=2,volume=0.5,afade=t=in:st=0:d=0.5,afade=t=out:st=1:d=1,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=2000:all=1[a0]');
		assert.deepStrictEqual(studioAtempoChain(16), ['atempo=2', 'atempo=2', 'atempo=2', 'atempo=2']);
		assert.deepStrictEqual(studioAtempoChain(0.1), ['atempo=0.5', 'atempo=0.5', 'atempo=0.5', 'atempo=0.8']);
		assert.deepStrictEqual(studioAtempoChain(3), ['atempo=2', 'atempo=1.5']);
		assert.deepStrictEqual(studioAtempoChain(1), []);
	});

	test('hidden tracks draw nothing, muted tracks sound nothing, a silent video has no sound input', () => {
		const ops: IStudioOp[] = [
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 3 },
			{ type: 'add_clip', id: 'c2', track: 'v2', asset: 'b', duration: 3 },
			{ type: 'add_clip', id: 'mu', track: 'a1', asset: 'm', duration: 3 },
		];
		const all = graph(plan(ops)).join(';');
		assert.ok(all.includes('[0:v:0]') && all.includes('[1:v:0]') && all.includes('[0:a:0]') && all.includes('[2:a:0]') && !all.includes('[1:a:0]'));
		assert.ok(all.includes('amix=inputs=3'));
		const made = plan([...ops, { type: 'update_track', id: 'v1', hidden: true }, { type: 'update_track', id: 'a1', muted: true }]);
		const some = graph(made).join(';');
		// The hidden video track still sounds; the muted music is not even opened.
		assert.ok(!some.includes(':v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2[c1]') && some.includes('[c0]') && some.includes('[1:a:0]') && some.includes('amix=inputs=2'));
		assert.ok(!made.args.includes('/m/music.mp3'));
		const quiet = graph(plan([{ type: 'add_clip', track: 'v1', asset: 'b', duration: 3 }])).join(';');
		assert.ok(quiet.endsWith('[abed]amix=inputs=1:normalize=0:duration=first[aout]'));
	});

	test('frame, preview and export: the window of time, the size and the encoder', () => {
		const ops: IStudioOp[] = [
			{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 6 },
			{ type: 'add_effect', clip: 'c1', effect: 'blur', params: { radius: 8 } },
			{ type: 'add_effect', clip: 'c1', effect: 'fadeIn', params: { seconds: 2 } },
			{ type: 'add_clip', id: 'mu', track: 'a1', asset: 'm', start: 1, duration: 5 },
			{ type: 'set_clip', id: 'mu', audioFadeIn: 2 },
		];
		const frame = plan(ops, { kind: 'frame', at: 1.5 }, 'frame.jpg');
		assert.deepStrictEqual(frame.args.slice(1, 6), ['-ss', '1.5', '-t', '0.0667', '-i']);
		assert.deepStrictEqual(graph(frame), [
			'color=c=0x000000:s=960x540:r=30:d=0.0667[v0]',
			// Time counts from the clip's start for its fade, then from the window's.
			'[0:v:0]setpts=PTS-STARTPTS+1.5/TB,scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,gblur=sigma=3,format=rgba,fade=t=in:st=0:d=2:alpha=1,setpts=PTS-1.5/TB[c0]',
			'[v0][c0]overlay=x=(W-w)/2+0*W:y=(H-h)/2+0*H:enable=\'gte(t,0)*lt(t,0.0667)\':eof_action=pass[v1]',
			'[v1]format=yuv420p[vout]',
		]);
		assert.deepStrictEqual(frame.args.slice(frame.args.indexOf('-map')), ['-map', '[vout]', '-an', '-frames:v', '1', '-update', '1', '-q:v', '3', 'frame.jpg']);
		const png = plan(ops, { kind: 'frame', at: 99, size: 320, label: '0:05.9' }, 'frame.png');
		assert.strictEqual(png.from, 6 - 1 / 30, 'a time past the end is the last frame');
		assert.strictEqual(graph(png).at(-1), '[v1]drawtext=text=0\\\\:05.9:expansion=none:x=6:y=6:fontsize=h/14:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=5,format=rgb24[vout]');
		assert.ok(!png.args.includes('-q:v') && png.args.includes('320x180') === false && graph(png)[0].startsWith('color=c=0x000000:s=320x180'));

		const preview = plan(ops, { kind: 'preview', from: 2, to: 5 });
		assert.deepStrictEqual(preview.args.slice(1, 11), ['-ss', '2', '-t', '3', '-i', '/m/a.mp4', '-ss', '1', '-t', '3']);
		const lines = graph(preview);
		assert.strictEqual(lines[0], 'color=c=0x000000:s=640x360:r=30:d=3[v0]');
		assert.strictEqual(lines[6], '[1:a:0]asetpts=PTS-STARTPTS,asetpts=PTS+1/TB,afade=t=in:st=0:d=2,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]');
		assert.deepStrictEqual(preview.args.slice(preview.args.indexOf('-t', 12)), ['-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '/out/x.mp4']);
		assert.strictEqual(preview.duration, 3);
	});

	test('nothing to render is an error, not a command', () => {
		const empty = studioFfmpegArgs(createStudioProject('p', 'Empty'), { kind: 'export' }, asset => asset.path, 'x.mp4');
		assert.ok('error' in empty && /no clips/.test(empty.error));
		const outside = studioFfmpegArgs(project([{ type: 'add_clip', track: 'v1', asset: 'a', duration: 3 }]), { kind: 'preview', from: 5, to: 9 }, asset => asset.path, 'x.mp4');
		assert.ok('error' in outside && /Nothing to render/.test(outside.error));
		assert.ok('error' in studioContactSheetPlan(createStudioProject('p', 'Empty'), {}, asset => asset.path));
	});

	test('a contact sheet: one labelled frame per time, then the tile', () => {
		const sheet = studioContactSheetPlan(project([{ type: 'add_clip', track: 'v1', asset: 'a', duration: 6 }]), { count: 4 }, asset => asset.path);
		assert.ok(!('error' in sheet));
		assert.deepStrictEqual(sheet.times, [0.75, 2.25, 3.75, 5.25]);
		assert.strictEqual(sheet.commands.length, 5);
		assert.strictEqual(sheet.commands[1].at(-1), 'cell-02.jpg');
		assert.ok(sheet.commands[1].join(' ').includes('drawtext=text=0\\\\:02.3:'));
		assert.deepStrictEqual(sheet.commands[4].slice(1, 7), ['-pattern_type', 'glob', '-i', 'cell-*.jpg', '-vf', 'tile=2x2:padding=6:margin=6:color=0x202020']);
		const script = studioTempScript('job/../1', [['-y', '-i', 'it\'s.mp4', 'frame.jpg']], true);
		assert.ok(script.includes('/volt-studio/job1"') && script.includes('ffmpeg -nostats -v error -progress pipe:1 \'-y\' \'-i\' \'it\'\\\'\'s.mp4\' \'frame.jpg\' </dev/null || exit $?'));
	});

	test('the tools: seven names, what a file is, where a project and an export go', () => {
		assert.deepStrictEqual(STUDIO_TOOLS.map(tool => tool.name), ['studio_open', 'studio_read', 'studio_capabilities', 'studio_apply', 'studio_history', 'studio_render', 'studio_analyze']);
		assert.ok(isStudioToolName('studio_apply') && !isStudioToolName('video_edit_apply'));
		assert.ok(STUDIO_TOOLS.every(tool => tool.description.length < 520), 'every chat pays for these descriptions');
		assert.deepStrictEqual(['a.MOV', 'b.mp3', 'c.png', 'd.pdf', 'e.txt'].map(studioAssetKindOf), ['video', 'audio', 'image', undefined, undefined]);
		assert.strictEqual(studioProjectPathFor('/clips/intro.mov'), '/clips/intro.voltstudio');
		assert.strictEqual(studioProjectPathFor('/clips/intro.mov', 3), '/clips/intro-3.voltstudio');
		assert.strictEqual(studioExportPath('/clips/ad.voltstudio'), '/clips/ad.mp4');
		assert.strictEqual(studioExportPath('ad.voltstudio', 2), 'ad-2.mp4');
		const capabilities = describeStudioCapabilities();
		assert.ok(capabilities.includes('- split_clip:') && capabilities.includes('- blur (Blur): radius [0, 50, 8]') && capabilities.includes('- grayscale (Black and white)'));
	});
});
