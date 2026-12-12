/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IStudioOp } from '../../../common/studio/studioOps.js';
import { createStudioProject, IStudioKeyframe, IStudioProject, STUDIO_EFFECTS, STUDIO_TRANSITIONS, StudioEase, studioEase, studioKeyframeValue, StudioTransitionType } from '../../../common/studio/studioProject.js';
import { IStudioRenderSpec, parseStudioAnalysis, STUDIO_MOTION_REST, studioAnalysisArgs, studioAnalysisScript, studioAudioEffectChain, studioFfmpegArgs, studioKeyframeExpr, studioTransitionHolds, studioTransitionKeys, studioTransitionSpans, studioTransitionState } from '../../../common/studio/studioRender.js';
import { applyStudioOps, createStudioState, STUDIO_HUMAN } from '../../../common/studio/studioState.js';
import { describeStudioCapabilities, parseStudioAudioFacts, STUDIO_NOTES } from '../../../common/studio/studioTools.js';

/**
 * A reader for the ffmpeg expressions the renderer writes (numbers, `t`, brackets, + - * /, and the
 * functions it uses), so a test can ask an expression what it is worth at a time.
 */
function evaluate(expression: string, t: number): number {
	let at = 0;
	const peek = () => expression[at];
	const functions: Record<string, (args: (() => number)[]) => number> = {
		if: args => args[0]() !== 0 ? args[1]() : args[2](),
		lt: args => args[0]() < args[1]() ? 1 : 0,
		lte: args => args[0]() <= args[1]() ? 1 : 0,
		gt: args => args[0]() > args[1]() ? 1 : 0,
		gte: args => args[0]() >= args[1]() ? 1 : 0,
		pow: args => Math.pow(args[0](), args[1]()),
		min: args => Math.min(args[0](), args[1]()),
		max: args => Math.max(args[0](), args[1]()),
	};
	// Each part is read into a function, so `if` works out only the side it takes, as ffmpeg does.
	const sum = (): (() => number) => {
		let left = product();
		while (peek() === '+' || peek() === '-') {
			const minus = expression[at++] === '-';
			const a = left;
			const b = product();
			left = () => minus ? a() - b() : a() + b();
		}
		return left;
	};
	const product = (): (() => number) => {
		let left = factor();
		while (peek() === '*' || peek() === '/') {
			const divide = expression[at++] === '/';
			const a = left;
			const b = factor();
			left = () => divide ? a() / b() : a() * b();
		}
		return left;
	};
	const factor = (): (() => number) => {
		if (peek() === '-') {
			at++;
			const inner = factor();
			return () => -inner();
		}
		if (peek() === '(') {
			at++;
			const inner = sum();
			assert.strictEqual(expression[at++], ')');
			return inner;
		}
		const number = /^\d+(?:\.\d+)?/.exec(expression.slice(at));
		if (number) {
			at += number[0].length;
			return () => Number(number[0]);
		}
		const name = /^[a-z]+/.exec(expression.slice(at))?.[0] ?? assert.fail(`cannot read "${expression.slice(at, at + 20)}"`);
		at += name.length;
		if (name === 't') {
			return () => t;
		}
		assert.strictEqual(expression[at++], '(', name);
		const args = [sum()];
		while (peek() === ',') {
			at++;
			args.push(sum());
		}
		assert.strictEqual(expression[at++], ')');
		return () => (functions[name] ?? assert.fail(`no function ${name}`))(args);
	};
	const value = sum();
	assert.strictEqual(at, expression.length, `read all of ${expression}`);
	return value();
}

const DIR = '/m';
const MEDIA: IStudioOp[] = [
	{ type: 'add_asset', id: 'a', path: `${DIR}/a.mp4`, kind: 'video', duration: 10, width: 1280, height: 720, hasAudio: true },
	{ type: 'add_asset', id: 'b', path: `${DIR}/b.mp4`, kind: 'video', duration: 10, width: 1280, height: 720, hasAudio: true },
	{ type: 'add_asset', id: 'logo', path: 'logo.png', kind: 'image', width: 400, height: 300 },
	{ type: 'add_asset', id: 'm', path: `${DIR}/music.mp3`, kind: 'audio', duration: 20 },
	{ type: 'add_track', id: 'v1', kind: 'video' },
	{ type: 'add_track', id: 'v2', kind: 'overlay' },
	{ type: 'add_track', id: 't1', kind: 'text' },
	{ type: 'add_track', id: 'a1', kind: 'audio' },
	{ type: 'add_clip', id: 'c1', track: 'v1', asset: 'a', duration: 3 },
	{ type: 'add_clip', id: 'c2', track: 'v1', asset: 'b', duration: 3 },
	{ type: 'add_clip', id: 'mu', track: 'a1', asset: 'm', duration: 6 },
];

function project(ops: IStudioOp[]): IStudioProject {
	let next = 0;
	const result = applyStudioOps(createStudioState(createStudioProject('p', 'Test', { width: 1280, height: 720, fps: 30 })), [...MEDIA, ...ops], { actor: STUDIO_HUMAN, now: 1, newId: prefix => `${prefix}-${++next}` });
	assert.strictEqual(result.error, undefined);
	return result.state.project;
}

function render(ops: IStudioOp[], request: IStudioRenderSpec = { kind: 'export' }): { readonly args: readonly string[]; readonly lines: string[]; readonly of: (label: string) => string } {
	const made = studioFfmpegArgs(project(ops), request, asset => asset.path.startsWith('/') ? asset.path : `/proj/${asset.path}`, '/out/x.mp4', path => path.startsWith('/') ? path : `/proj/${path}`);
	assert.ok(!('error' in made), 'error' in made ? made.error : '');
	const lines = made.args[made.args.indexOf('-filter_complex') + 1].split(/(?<!\\);/);
	// The chain that ends in a label (a clip's chain can hold `;` inside it: its last part is the one that carries the label).
	return { args: made.args, lines, of: label => lines.find(line => line.endsWith(`[${label}]`)) ?? assert.fail(`no chain ends in [${label}]:\n${lines.join('\n')}`) };
}

suite('Volt Studio render: keys, transitions, sound', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a key list as an expression gives what studioKeyframeValue gives', () => {
		const lists: IStudioKeyframe[][] = [
			[{ t: 0.5, value: 2 }],
			[{ t: 0, value: 0 }, { t: 2, value: 1 }],
			[{ t: 0.5, value: -0.3, ease: 'linear' }, { t: 1.5, value: 0.4, ease: 'in' }, { t: 2, value: 0.4, ease: 'out' }, { t: 3.25, value: -1, ease: 'hold' }, { t: 4, value: 2, ease: 'inOut' }, { t: 5, value: 0 }],
			[{ t: 0, value: 1, ease: 'hold' }, { t: 1, value: 0, ease: 'hold' }, { t: 1, value: 0.5 }, { t: 2, value: 1 }],
			[{ t: 1, value: 1.5, ease: 'out' }, { t: 3, value: 0.25 }],
		];
		for (const keys of lists) {
			for (const [time, shift] of [['t', 0], ['(t-1.5)', 1.5], ['(t+0.25)', -0.25]] as const) {
				const expression = studioKeyframeExpr(keys, time);
				for (let local = -1; local <= 6; local += 0.0625) {
					const want = studioKeyframeValue(keys, local)!;
					const got = evaluate(expression, local + shift);
					assert.ok(Math.abs(got - want) < 1e-3, `${expression} at ${local}: ${got}, not ${want}`);
				}
				// On the keys themselves, where a hold jumps.
				for (const key of keys) {
					assert.ok(Math.abs(evaluate(expression, key.t + shift) - studioKeyframeValue(keys, key.t)!) < 1e-3, `${expression} on the key at ${key.t}`);
				}
			}
		}
		assert.strictEqual(studioKeyframeExpr([{ t: 0, value: 0, ease: 'linear' }, { t: 2, value: 1 }], 't'), 'if(lte(t,0),0,if(lte(t,2),0+1*((t-0)/2),1))');
		assert.strictEqual(studioKeyframeExpr([{ t: 1, value: 0.5 }], 't'), '0.5');
		assert.strictEqual(studioKeyframeExpr([{ t: 0, value: 1, ease: 'hold' }, { t: 1, value: -2 }], '(t-3)'), 'if(lte((t-3),0),1,if(lte((t-3),1),1,(-2)))');
	});

	test('each easing as an expression is the contract\'s curve', () => {
		for (const ease of ['linear', 'in', 'out', 'inOut', undefined] as (StudioEase | undefined)[]) {
			const expression = studioKeyframeExpr([{ t: 0, value: 0, ease }, { t: 1, value: 1 }], 't');
			for (let k = 0; k <= 1; k += 0.05) {
				assert.ok(Math.abs(evaluate(expression, k) - studioEase(ease, k)) < 1e-6, `${ease} at ${k}`);
			}
		}
	});

	test('transitions as keys: what each moves, inside the clip, never overlapping', () => {
		const clip = { duration: 4, transitionIn: { type: 'wipeRight', duration: 1, ease: 'linear' }, transitionOut: { type: 'zoom', duration: 0.5, ease: 'linear' } } as const;
		assert.deepStrictEqual(studioTransitionKeys(clip), {
			wipeX: [{ t: 0, value: 0, ease: 'linear' }, { t: 1, value: 1, ease: 'hold' }],
			alpha: [{ t: 3.5, value: 1, ease: 'linear' }, { t: 4, value: 0 }],
			zoom: [{ t: 3.5, value: 1, ease: 'linear' }, { t: 4, value: 1.5 }],
		});
		assert.deepStrictEqual(studioTransitionState(clip, 0.25), { ...STUDIO_MOTION_REST, wipeX: 0.25 });
		assert.deepStrictEqual(studioTransitionState(clip, 2), STUDIO_MOTION_REST);
		assert.deepStrictEqual(studioTransitionState(clip, 3.75), { ...STUDIO_MOTION_REST, alpha: 0.5, zoom: 1.25 });
		// Every transition starts and ends away from rest, and rests in between.
		for (const type of Object.keys(STUDIO_TRANSITIONS) as StudioTransitionType[]) {
			const both = { duration: 2, transitionIn: { type, duration: 0.5 }, transitionOut: { type, duration: 0.5 } };
			assert.notDeepStrictEqual(studioTransitionState(both, 0), STUDIO_MOTION_REST, type);
			assert.notDeepStrictEqual(studioTransitionState(both, 2), STUDIO_MOTION_REST, type);
			assert.deepStrictEqual(studioTransitionState(both, 1), STUDIO_MOTION_REST, type);
		}
		// Longer than the clip: the way in takes what there is, the way out what is left.
		assert.deepStrictEqual(studioTransitionSpans({ duration: 1, transitionIn: { type: 'fade', duration: 0.75 }, transitionOut: { type: 'fade', duration: 5 } }), { in: 0.75, out: 0.25 });
		assert.deepStrictEqual(studioTransitionSpans({ duration: 1, transitionIn: { type: 'fade', duration: 3 }, transitionOut: { type: 'fade', duration: 5 } }), { in: 1, out: 0 });
	});

	test('a dissolve on a clip that follows another: the earlier one\'s last frame is held under it, the sound fades', () => {
		const ops: IStudioOp[] = [{ type: 'set_transition', id: 'c2', edge: 'in', transition: 'dissolve', duration: 1, ease: 'linear' }];
		assert.deepStrictEqual([...studioTransitionHolds(project(ops))], [['c1', 1]]);
		const made = render(ops);
		const level = 'if(lte(t,0),0,if(lte(t,1),0+1*((t-0)/1),1))';
		assert.strictEqual(made.of('c0'), '[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,tpad=stop_mode=clone:stop_duration=1[c0]');
		assert.ok(made.lines.includes('[v0][c0]overlay=x=(W-w)/2+0*W:y=(H-h)/2+0*H:enable=\'gte(t,0)*lt(t,4)\':eof_action=pass[v1]'));
		assert.strictEqual(made.of('c1'), `[c1op][c1oa]alphamerge,setpts=PTS+3/TB[c1]`);
		assert.ok(made.lines.includes(`[c1oq]alphaextract,eq=contrast='${level}':brightness='(${level}-1)/2':eval=frame[c1oa]`));
		assert.ok(made.lines.includes('[1:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,split[c1op][c1oq]'));
		assert.strictEqual(made.of('a1'), '[1:a:0]asetpts=PTS-STARTPTS,afade=t=in:st=0:d=1,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=3000:all=1[a1]');
		// A gap between the two, or no transition: nothing is held.
		assert.strictEqual(studioTransitionHolds(project([...ops, { type: 'move_clip', id: 'c2', start: 3.5 }])).size, 0);
		assert.strictEqual(studioTransitionHolds(project([])).size, 0);
	});

	test('a frame drawn inside the hold opens the earlier clip at its last frame', () => {
		const made = render([{ type: 'set_transition', id: 'c2', edge: 'in', transition: 'wipeLeft', duration: 1 }], { kind: 'frame', at: 3.5 });
		// 3 s long at 30 fps: its last frame is at 2.9667.
		assert.deepStrictEqual(made.args.slice(1, 6), ['-ss', '2.9667', '-t', '0.0333', '-i']);
		assert.ok(made.of('c0').startsWith('[0:v:0]setpts=PTS-STARTPTS+2.9667/TB,') && made.of('c0').endsWith('tpad=stop_mode=clone:stop_duration=1,setpts=PTS-3.5/TB[c0]'));
		assert.ok(made.lines.some(line => line.startsWith('[v0][c0]overlay=') && line.includes('enable=\'gte(t,0)*lt(t,0.0667)\'')));
	});

	test('wipes travel a clip-sized view over see-through margins, slides move the clip, a zoom sizes it, a fade darkens it', () => {
		const one = (type: string, edge = 'in') => render([{ type: 'set_transition', id: 'c1', edge, transition: type, duration: 1, ease: 'linear' }]);
		const coming = (from: number) => `if(lte(t,0),${from < 0 ? `(${from})` : from},if(lte(t,1),${from < 0 ? `(${from})` : from}+${1 - from < 0 ? `(${1 - from})` : 1 - from}*((t-0)/1),1))`;
		const wipe = one('wipeRight');
		assert.ok(wipe.of('c0').includes(`format=rgba,pad=iw*3:ih:iw:0:color=black@0,crop=w=iw/3:h=ih:x='iw/3*(${coming(0)})':y='0'`));
		assert.ok(wipe.lines.includes(`[v0][c0]overlay=x='(W-w)/2+0*W+w*((${coming(0)})-1)':y=(H-h)/2+0*H:enable='gte(t,0)*lt(t,3)':eof_action=pass[v1]`));
		assert.ok(one('wipeLeft').of('c0').includes(`x='iw/3*(${coming(2)})'`));
		assert.ok(one('wipeUp').of('c0').includes(`pad=iw:ih*3:0:ih:color=black@0,crop=w=iw:h=ih/3:x='0':y='ih/3*(${coming(2)})'`));
		const slide = one('slideLeft');
		assert.ok(!slide.of('c0').includes('pad=') && !slide.of('c0').includes('format=rgba'));
		assert.ok(slide.lines.includes(`[v0][c0]overlay=x='(W-w)/2+0*W+(if(lte(t,0),1,if(lte(t,1),1+(-1)*((t-0)/1),0)))*W':y=(H-h)/2+0*H:enable='gte(t,0)*lt(t,3)':eof_action=pass[v1]`));
		assert.ok(one('slideDown').lines.some(line => line.includes(`:y='(H-h)/2+0*H+(if(lte(t,0),(-1),if(lte(t,1),(-1)+1*((t-0)/1),0)))*H'`)));
		const zoom = one('zoom');
		assert.ok(zoom.of('c0').endsWith(`alphamerge,scale=w='max(2,trunc(iw*(${coming(0.5)})/2)*2)':h='max(2,trunc(ih*(${coming(0.5)})/2)*2)':eval=frame[c0]`));
		const fade = one('fade');
		assert.ok(fade.of('c0').endsWith(`force_divisible_by=2,eq=contrast='${coming(0)}':brightness='(${coming(0)}-1)/2':saturation='${coming(0)}':eval=frame[c0]`));
		// Leaving: the clip's last second, counted from the clip's own start.
		const leaving = one('dissolve', 'out');
		assert.ok(leaving.lines.some(line => line.includes(`eq=contrast='if(lte(t,2),1,if(lte(t,3),1+(-1)*((t-2)/1),0))'`)));
		assert.ok(leaving.of('a0').includes('afade=t=out:st=2:d=1'));
	});

	test('a clip later on the timeline: its keys count from its own start, in the clip\'s chain and in the overlay', () => {
		const made = render([
			{ type: 'add_clip', id: 'lg', track: 'v2', asset: 'logo', start: 1.5, duration: 2 },
			{ type: 'set_keyframes', id: 'lg', prop: 'x', keys: [{ t: 0, value: -0.2, ease: 'linear' }, { t: 2, value: 0.2 }] },
			{ type: 'set_keyframes', id: 'lg', prop: 'scale', keys: [{ t: 0, value: 0.25, ease: 'linear' }, { t: 2, value: 0.5 }] },
			{ type: 'set_keyframes', id: 'lg', prop: 'rotate', keys: [{ t: 0, value: 0, ease: 'linear' }, { t: 2, value: 90 }] },
			{ type: 'set_keyframes', id: 'lg', prop: 'opacity', keys: [{ t: 0, value: 0, ease: 'hold' }, { t: 1, value: 1 }] },
			{ type: 'set_transform', id: 'lg', opacity: 0.3, scale: 0.1, y: 0.25 },
		]);
		const chain = made.lines.filter(line => line.includes('c2'));
		// Scaled to the largest its keys reach (not the fixed scale), turned in a frame as wide as its diagonal, then brought down frame by frame.
		assert.ok(chain[0].startsWith('[2:v:0]setpts=PTS-STARTPTS,scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,rotate=\'(if(lte(t,0),0,if(lte(t,2),0+90*((t-0)/2),90)))*PI/180\':ow=\'ceil(hypot(iw,ih)/2)*2\':oh=\'ceil(hypot(iw,ih)/2)*2\':c=black@0,split[c2op][c2oq]'));
		// The keys replace the fixed opacity.
		assert.ok(chain.some(line => line === '[c2oq]alphaextract,eq=contrast=\'if(lte(t,0),0,if(lte(t,1),0,1))\':brightness=\'(if(lte(t,0),0,if(lte(t,1),0,1))-1)/2\':eval=frame[c2oa]'));
		const sized = 'if(lte(t,0),0.25,if(lte(t,2),0.25+0.25*((t-0)/2),0.5))';
		assert.strictEqual(made.of('c2'), `[c2op][c2oa]alphamerge,scale=w='max(2,trunc(iw*(${sized})/0.5/2)*2)':h='max(2,trunc(ih*(${sized})/0.5/2)*2)':eval=frame,setpts=PTS+1.5/TB[c2]`);
		assert.ok(made.lines.some(line => line.endsWith(`[c2]overlay=x='(W-w)/2+(if(lte((t-1.5),0),(-0.2),if(lte((t-1.5),2),(-0.2)+0.4*(((t-1.5)-0)/2),0.2)))*W':y=(H-h)/2+0.25*H:enable='gte(t,1.5)*lt(t,3.5)':eof_action=pass[v3]`)));
	});

	test('a text animates its place and its opacity, and slides or fades in', () => {
		const made = render([
			{ type: 'add_clip', id: 'tx', track: 't1', text: 'Hello', start: 1, duration: 2 },
			{ type: 'set_transform', id: 'tx', opacity: 0.5 },
			{ type: 'set_keyframes', id: 'tx', prop: 'y', keys: [{ t: 0, value: 0.3, ease: 'linear' }, { t: 2, value: 0 }] },
			{ type: 'set_keyframes', id: 'tx', prop: 'opacity', keys: [{ t: 0, value: 0, ease: 'linear' }, { t: 1, value: 1 }] },
			{ type: 'set_transition', id: 'tx', edge: 'in', transition: 'slideRight', duration: 0.5, ease: 'linear' },
			{ type: 'set_transition', id: 'tx', edge: 'out', transition: 'wipeUp', duration: 0.5, ease: 'linear' },
		]);
		const drawn = made.lines.find(line => line.includes('drawtext=text=Hello'))!;
		assert.ok(drawn.includes(':fontcolor=0xffffff:'), 'the keys replace the fixed opacity');
		assert.ok(drawn.includes(`:alpha='(if(lte((t-1),0),0,if(lte((t-1),1),0+1*(((t-1)-0)/1),1)))*(if(lte((t-1),1.5),1,if(lte((t-1),2),1+(-1)*(((t-1)-1.5)/0.5),0)))'`));
		assert.ok(drawn.includes(`:x='w/2+0*w+(if(lte((t-1),0),(-1),if(lte((t-1),0.5),(-1)+1*(((t-1)-0)/0.5),0)))*w-text_w/2'`));
		assert.ok(drawn.includes(`:y='(h-70)/2+(if(lte((t-1),0),0.3,if(lte((t-1),2),0.3+(-0.3)*(((t-1)-0)/2),0)))*h+0'`));
	});

	test('picture effects as filters, a LUT part of the way, every effect honouring off', () => {
		const chain = (ops: IStudioOp[]) => render(ops).lines.filter(line => line.includes('c0') && !line.includes('overlay')).join(';').replace('[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,', '').replace(/\[c0\]$/, '');
		const fx = (effect: string, params?: Record<string, number>, file?: string): IStudioOp => ({ type: 'add_effect', clip: 'c1', effect, id: effect, ...(params ? { params } : {}), ...(file ? { file } : {}) });
		assert.strictEqual(chain([fx('exposure', { stops: 1 }), fx('tint', { value: 0.5 }), fx('hue', { degrees: -30 }), fx('gamma', { value: 1.5 })]), 'colorlevels=rimax=0.5:gimax=0.5:bimax=0.5,colorbalance=gs=-0.125:gm=-0.25:gh=-0.125,hue=h=-30,eq=gamma=1.5');
		assert.strictEqual(chain([fx('exposure', { stops: -1 })]), 'colorlevels=romax=0.5:gomax=0.5:bomax=0.5');
		assert.strictEqual(chain([fx('tones', { highlights: -1, shadows: 1, whites: 1, blacks: -1 })]), 'curves=all=\'0.15/0 0.25/0.4 0.75/0.6 0.85/1\'');
		assert.strictEqual(chain([fx('tones', { whites: -1, blacks: 1 })]), 'curves=all=\'0/0.15 0.25/0.25 0.75/0.75 1/0.85\'');
		assert.strictEqual(chain([fx('wheels', { liftR: 0.1, gammaG: -0.2, gainB: 0.3 })]), 'colorbalance=rs=0.1:gm=-0.2:bh=0.3');
		assert.strictEqual(chain([fx('curve', { amount: 1 })]), 'curves=all=\'0/0 0.25/0.15 0.75/0.85 1/1\'');
		assert.strictEqual(chain([fx('lut', undefined, 'looks/teal.cube')]), 'lut3d=file=/proj/looks/teal.cube');
		assert.strictEqual(chain([fx('lut', { intensity: 0.4 }, '/l/a:b.cube'), fx('grayscale')]), 'format=rgba,split[c0l0p][c0l0q];[c0l0q]lut3d=file=/l/a\\\\:b.cube[c0l0g];[c0l0g][c0l0p]blend=all_mode=normal:all_opacity=0.4,hue=s=0');
		// At rest or off: no filter at all.
		assert.strictEqual(chain(['exposure', 'tint', 'hue', 'gamma', 'tones', 'wheels'].map(type => fx(type))), '[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2');
		assert.strictEqual(chain([fx('exposure', { stops: 2 }), fx('lut', undefined, 'a.cube'), { type: 'update_effect', clip: 'c1', id: 'exposure', off: true }, { type: 'update_effect', clip: 'c1', id: 'lut', off: true }]), '[0:v:0]setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2');
	});

	test('sound effects as filters, in the clip\'s order', () => {
		const one = (type: string, params: Record<string, number> = {}) => studioAudioEffectChain([{ id: 'x', type: type as keyof typeof STUDIO_EFFECTS, params: { ...Object.fromEntries(Object.entries(STUDIO_EFFECTS[type as keyof typeof STUDIO_EFFECTS].params).map(([name, range]) => [name, (range as readonly number[])[2]])), ...params } }]);
		assert.deepStrictEqual(one('eq'), []);
		assert.deepStrictEqual(one('eq', { low: -6, mid: 3, high: 4, midFreq: 2500 }), ['bass=g=-6:f=120', 'equalizer=f=2500:t=q:w=1:g=3', 'treble=g=4:f=8000']);
		assert.deepStrictEqual(one('highpass'), ['highpass=f=80']);
		assert.deepStrictEqual(one('lowpass'), ['lowpass=f=12000']);
		assert.deepStrictEqual(one('pitch'), []);
		assert.deepStrictEqual(one('pitch', { semitones: 12 }), ['aresample=48000', 'asetrate=96000', 'aresample=48000', 'atempo=0.5']);
		assert.deepStrictEqual(one('pitch', { semitones: -5 }), ['aresample=48000', 'asetrate=35959', 'aresample=48000', 'atempo=1.3348']);
		assert.deepStrictEqual(one('distortion', { drive: 1 }), ['volume=10', 'asoftclip=type=tanh', 'volume=0.3162']);
		assert.deepStrictEqual(one('compressor'), ['acompressor=threshold=-18dB:ratio=3:attack=10:release=150:makeup=0dB']);
		assert.deepStrictEqual(one('limiter'), ['alimiter=limit=-1dB:level=disabled']);
		assert.deepStrictEqual(one('gate'), ['agate=threshold=-45dB']);
		assert.deepStrictEqual(one('normalize'), ['loudnorm=I=-14:TP=-1.5:LRA=11', 'aresample=48000']);
		assert.deepStrictEqual(one('reverb'), ['aecho=0.875:1:53|77.91|112.89|153.17|196.63|247.51:0.16|0.13|0.1|0.08|0.06|0.044']);
		assert.deepStrictEqual(one('reverb', { mix: 0 }), []);
		assert.deepStrictEqual(one('delay'), ['aecho=0.875:1:250|500|750:0.25|0.075|0.0225']);
		assert.deepStrictEqual(one('delay', { time: 100, feedback: 0.5, mix: 0.4 }), ['aecho=0.8:1:100|200|300|400|500:0.4|0.2|0.1|0.05|0.025']);
		assert.deepStrictEqual(one('denoise'), ['afftdn=nr=21:nf=-40:tn=1']);
		assert.strictEqual(studioAudioEffectChain([{ id: 'x', type: 'highpass', params: { freq: 80 }, off: true }, { id: 'y', type: 'blur', params: { radius: 8 } }]).length, 0);
		// Every sound effect has a filter, and none of them is a picture's.
		for (const [type, info] of Object.entries(STUDIO_EFFECTS)) {
			if (info.kind === 'audio') {
				const params: Record<string, number> = type === 'eq' ? { low: 1 } : type === 'pitch' ? { semitones: 1 } : {};
				assert.ok(one(type, params).length > 0, type);
			}
		}

		const made = render([
			{ type: 'set_clip', id: 'mu', volume: 0.5, audioFadeIn: 1, pan: -0.5 },
			{ type: 'add_effect', clip: 'mu', effect: 'highpass' }, { type: 'add_effect', clip: 'mu', effect: 'compressor' }, { type: 'add_effect', clip: 'mu', effect: 'gate', id: 'g' }, { type: 'update_effect', clip: 'mu', id: 'g', off: true },
			{ type: 'add_effect', clip: 'c1', effect: 'lowpass' }, { type: 'add_effect', clip: 'c1', effect: 'blur' },
			{ type: 'update_track', id: 'a1', volume: 0.8, pan: 0.25 },
		]);
		// Clip gain, its effects, its fades; then, in stereo, the track's fader and both pans together.
		assert.strictEqual(made.of('a2'), '[2:a:0]asetpts=PTS-STARTPTS,volume=0.5,highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=10:release=150:makeup=0dB,afade=t=in:st=0:d=1,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.8,pan=stereo|c0=1*c0|c1=0.75*c1[a2]');
		assert.strictEqual(made.of('a0'), '[0:a:0]asetpts=PTS-STARTPTS,lowpass=f=12000,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]');
		assert.ok(made.of('c0').includes('gblur=') && !made.of('c0').includes('lowpass'));
	});

	test('volume keys, solo, and the master bus', () => {
		const keyed = render([{ type: 'set_keyframes', id: 'mu', prop: 'volume', keys: [{ t: 0, value: 0, ease: 'linear' }, { t: 2, value: 1 }] }, { type: 'set_clip', id: 'mu', volume: 0 }], { kind: 'preview', from: 1, to: 4 });
		// The window cuts a second into the clip: its keys still count from its start.
		assert.strictEqual(keyed.of('a2'), '[2:a:0]asetpts=PTS-STARTPTS,asetpts=PTS+1/TB,volume=volume=\'if(lte(t,0),0,if(lte(t,2),0+1*((t-0)/2),1))\':eval=frame,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a2]');

		const solo = render([{ type: 'update_track', id: 'a1', solo: true }]);
		assert.strictEqual(solo.of('aout'), '[abed][a2]amix=inputs=2:normalize=0:duration=first[aout]');
		const silent = render([{ type: 'update_track', id: 'a1', volume: 0 }]);
		assert.strictEqual(silent.of('aout'), '[abed][a0][a1]amix=inputs=3:normalize=0:duration=first[aout]');
		const right = render([{ type: 'update_track', id: 'a1', pan: 1 }, { type: 'set_clip', id: 'mu', pan: 0.5 }]);
		assert.ok(right.of('a2').endsWith('channel_layouts=stereo,pan=stereo|c0=0*c0|c1=1*c1[a2]'));

		assert.strictEqual(render([{ type: 'set_master', volume: 0.5 }]).of('aout'), '[abed][a0][a1][a2]amix=inputs=4:normalize=0:duration=first,volume=0.5[aout]');
		assert.strictEqual(render([{ type: 'set_master', loudness: -14 }]).of('aout'), '[abed][a0][a1][a2]amix=inputs=4:normalize=0:duration=first,loudnorm=I=-14:TP=-1:LRA=11,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[aout]');
		const mastered = render([{ type: 'set_master', volume: 1.2, loudness: -16, limiter: true }]);
		assert.strictEqual(mastered.of('aout'), '[abed][a0][a1][a2]amix=inputs=4:normalize=0:duration=first,volume=1.2,loudnorm=I=-16:TP=-1:LRA=11,aresample=192000,alimiter=limit=-1.5dB:level=disabled,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[aout]');
		assert.deepStrictEqual(mastered.args.slice(mastered.args.indexOf('-c:a')), ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '/out/x.mp4']);
	});

	test('measuring: the mix through ebur128 and silencedetect, the picture through a scene select; what they print, read', () => {
		const source = project([{ type: 'set_master', limiter: true }]);
		const sound = studioAnalysisArgs(source, { from: 1, to: 5 }, asset => asset.path);
		assert.ok(!('error' in sound));
		const graph = sound.args[sound.args.indexOf('-filter_complex') + 1].split(';');
		assert.ok(!graph.some(line => line.includes('[vout]') || line.includes(':v:0]')), 'the sound alone draws no picture');
		assert.strictEqual(graph.at(-1), '[aout]ebur128=peak=true,silencedetect=noise=-35dB:d=0.4[ameasured]');
		assert.ok(graph.at(-2)!.endsWith('alimiter=limit=-1.5dB:level=disabled,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[aout]'), 'measured as it would be exported');
		assert.deepStrictEqual([sound.args.slice(-5), sound.from, sound.duration, sound.step], [['-map', '[ameasured]', '-f', 'null', '-'], 1, 4, 1]);
		const both = studioAnalysisArgs(source, { scenes: true, silenceDb: -50, silenceSeconds: 1 }, asset => asset.path);
		assert.ok(!('error' in both));
		assert.ok(both.args[both.args.indexOf('-filter_complex') + 1].includes('color=c=0x000000:s=320x180:r=30:d=6[v0]'));
		assert.ok(both.args[both.args.indexOf('-filter_complex') + 1].endsWith('silencedetect=noise=-50dB:d=1[ameasured];[vout]select=\'gt(scene,0.3)\',showinfo[vmeasured]'));
		assert.deepStrictEqual(both.args.slice(-10), ['-map', '[ameasured]', '-f', 'null', '-', '-map', '[vmeasured]', '-f', 'null', '-']);
		assert.strictEqual((studioAnalysisArgs(project([]), { from: 0, to: 3000 }, asset => asset.path) as { step: number }).step, 1);
		assert.ok('error' in studioAnalysisArgs(source, { from: 9 }, asset => asset.path));
		assert.ok('error' in studioAnalysisArgs(source, { sound: false }, asset => asset.path));
		const script = studioAnalysisScript({ args: ['-i', 'it\'s.mp4'], step: 2 });
		assert.ok(script.includes('ffmpeg \'-i\' \'it\'\\\'\'s.mp4\' </dev/null 2>&1; echo "VOLT_MEDIA_FACT=exit=$?"; } | awk -v step=2 '));

		// What a real run printed (3 s of two tones, 2 s of silence, 2 s of one tone), from 10 s into a timeline.
		const printed = ['pts_time:1.5', 'pts_time:3', 'silence_start: 3.00498', 'silence_end: 5.00508', 'I:         -15.1 LUFS', 'LRA:         6.5 LU', 'Peak:       -9.4 dBFS', 'VOLT_MEDIA_FACT=exit=0',
			'VOLT_STUDIO_M 0 -14', 'VOLT_STUDIO_M 1 -13.9', 'VOLT_STUDIO_M 2 -13.7', 'VOLT_STUDIO_M 3 -14.9', 'VOLT_STUDIO_M 4 -155.7', 'VOLT_STUDIO_M 5 -16.7', 'VOLT_STUDIO_M 6 -16.7'].join('\n');
		assert.deepStrictEqual(parseStudioAnalysis(printed, 10, 7), {
			loudness: { integrated: -15.1, range: 6.5, truePeak: -9.4, momentary: { from: 10, step: 1, lufs: [-14, -13.9, -13.7, -14.9, null, -16.7, -16.7] } },
			silences: [{ from: 13.005, to: 15.005 }],
			cuts: [11.5, 13],
			moreCuts: false,
		});
		// Silence to the end, and nothing but silence.
		const quiet = parseStudioAnalysis(['silence_start: 0', 'I:         -70.0 LUFS', 'LRA:         0.0 LU', 'Peak:       -inf dBFS', 'VOLT_MEDIA_FACT=exit=0', 'VOLT_STUDIO_M 0 -120.7', 'VOLT_STUDIO_M 2 -120.7'].join('\n'), 0, 4);
		assert.deepStrictEqual(quiet, { loudness: { integrated: undefined, range: 0, truePeak: undefined, momentary: { from: 0, step: 2, lufs: [null, null] } }, silences: [{ from: 0, to: 4 }], cuts: [], moreCuts: false });
		const failed = parseStudioAnalysis(['VOLT_MEDIA_FACT=exit=254', 'VOLT_STUDIO_SAID Error opening input file /nope.mp4.'].join('\n'), 0, 4);
		assert.ok('error' in failed && /exit 254.*Error opening input file/.test(failed.error));
		assert.ok('error' in parseStudioAnalysis('', 0, 4));
	});

	test('what agents are told: effects by kind with units, transitions, keys, the bus, recipes; a sound file\'s facts', () => {
		const told = describeStudioCapabilities();
		const picture = told.indexOf('Picture effects');
		const sound = told.indexOf('Sound effects');
		assert.ok(picture > 0 && sound > picture);
		assert.ok(told.indexOf('- exposure (Exposure): stops [-3, 3, 0]') > picture && told.indexOf('- exposure (Exposure)') < sound);
		assert.ok(told.indexOf('- compressor (Compressor): threshold [-60, 0, -18] dB, ratio [1, 20, 3], attack [0.1, 200, 10] ms, release [10, 2000, 150] ms, makeup [0, 24, 0] dB') > sound);
		assert.ok(told.includes('- lut (LUT), takes `file`: a .cube file: intensity [0, 1, 1]') && told.includes('- hue (Hue): degrees [-180, 180, 0] ') && told.includes('dynamics:\n- compressor'));
		for (const part of ['- set_keyframes:', '- set_transition:', '- ripple_trim:', '- roll_edit:', '- slip_clip:', '- slide_clip:', '- set_master:', '- update_marker:', '- update_asset:', '- move_effect:',
			'wipeLeft (Wipe left)', 'zoom (Zoom)', 'x, y, scale, rotate, opacity, volume', 'linear, in, out, inOut, hold', 'set_master', '-14 for TikTok', 'studio_analyze',
			'Remove silences', 'Clean, loud sound', 'highpass { freq: 80 }', 'Ken Burns', 'J cut', 'ripple_trim moves an edge']) {
			assert.ok(told.includes(part), part);
		}
		// What comes after the operations is facts about the place, never direction on what to make.
		const notes = STUDIO_NOTES.join('\n');
		for (const part of ['facts, not instructions', '1080x1920', 'studio_analyze', 'set_master', '-14 LUFS', '48 kHz']) {
			assert.ok(notes.includes(part), part);
		}
		for (const word of ['must', 'never', 'always', 'failure', 'has to']) {
			assert.ok(!new RegExp(`\\b${word}\\b`, 'i').test(notes), word);
		}

		assert.deepStrictEqual(parseStudioAudioFacts('{"streams":[{"codec_type":"audio","codec_name":"pcm_s16le","sample_rate":"48000","channels":1,"duration":"8.000000"}],"format":{"duration":"8.000000","size":"768078"}}'), { duration: 8, codec: 'pcm_s16le', channels: 1, sampleRate: 48000, size: 768078 });
		assert.strictEqual(parseStudioAudioFacts('{"streams":[{"codec_type":"video"}],"format":{}}'), undefined);
		assert.strictEqual(parseStudioAudioFacts('not json'), undefined);
	});
});
