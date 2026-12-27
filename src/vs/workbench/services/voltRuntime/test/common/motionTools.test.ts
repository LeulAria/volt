/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyIntent, priorWants } from '../../common/harness/intent.js';
import { hostToolSandboxUse } from '../../common/hostToolSandbox.js';
import { motionGuide, MOTION_GUIDE_TOPICS } from '../../common/motion/motionGuides.js';
import { filmNoteBlock, filmTime, motionOutput, MOTION_TEMPLATES } from '../../common/motion/motionTools.js';
import { CREATIVE_STANDARD_TOPICS } from '../../common/motion/creativeStandards.js';
import { paperOf } from '../../../../../platform/voltMotion/common/voltMotion.js';

suite('Volt motion tools', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('knows a request for a film, a rendered image or a 3D scene', () => {
		const wants = (text: string) => !!classifyIntent(text, 'agent').wantsMotion;
		assert.deepStrictEqual([
			'Make a 10 second launch film for Lumen', 'a promo video for the app', 'build a three.js racing game', 'render a product shot of the bottle', 'animate the logo into a loop',
		].map(wants), [true, true, true, true, true]);
		assert.deepStrictEqual(['fix the failing test in cart.ts', 'why does the event loop block here?', 'summarize this video file size bug', 'render the list with keys'].map(wants), [false, false, false, false]);
	});

	test('knows a request for cards, ads and brochures', () => {
		const wants = (text: string) => !!classifyIntent(text, 'agent').wantsMotion;
		assert.deepStrictEqual([
			'Make a 4-image continuous post for X announcing Halo', 'design a carousel for LinkedIn', 'three Instagram ads for the sale', 'a brochure for the clinic', 'plan a brand campaign with pictures',
		].map(wants), [true, true, true, true, true]);
		assert.deepStrictEqual(['fix the 3 cards in the settings page', 'post the form to /api/users', 'add a series of tests for the parser'].map(wants), [false, false, false]);
	});

	test('knows a request for a poster, an identity or an infographic, and leaves code alone', () => {
		const wants = (text: string) => !!classifyIntent(text, 'agent').wantsMotion;
		assert.deepStrictEqual([
			'design a poster for the jazz night', 'an infographic about water use', 'make a logo for SuperSword', 'a brand identity for a legal startup', 'create a wallpaper in blue gradients', 'a one-pager for the investors',
			'Make a polished product visualization of Orbit, a desk timer. Three stills from different angles.', 'a packshot of the bottle', 'key visual for the launch',
		].map(wants), [true, true, true, true, true, true, true, true, true]);
		assert.deepStrictEqual(['fix the logo alignment in the header', 'set the video poster attribute', 'create a banner component', 'render the logo in the sidebar'].map(wants), [false, false, false, false]);
	});

	test('a restart or "continue" keeps the creative tools of the request it carries on', () => {
		const prior = { wantsMotion: true };
		const wants = (text: string, context = {}) => !!classifyIntent(text, 'agent', context).wantsMotion;
		assert.deepStrictEqual([
			wants('[Volt] Your previous run stopped part way (Rate limited), and Volt restarted you to finish the task. Continue where you left off.', { prior }),
			wants('continue', { prior }), wants('try again please', { prior }), wants('Make a 4-card X campaign for Tally'),
		], [true, true, true, true]);
		// A new request in the same chat is judged on its own words; a restart with nothing before it has nothing to carry.
		assert.deepStrictEqual([wants('now fix the failing test in cart.ts', { prior }), wants('continue'), wants('[Volt] Your previous run stopped part way, and Volt restarted you to finish the task.')], [false, false, false]);
		// It is read from the chat's own messages, past earlier restarts, so it holds after Volt restarted too.
		const said = (...texts: string[]) => texts.map(content => ({ role: 'user', content }));
		assert.deepStrictEqual([
			priorWants(said('Make a brochure for Northwind Cycles', '[Volt] Volt restarted while you were working, so your previous run was cut off part way.', 'continue')),
			priorWants(said('Make a brochure for Northwind Cycles', 'fix the failing test in cart.ts')), priorWants([]),
		], [{ wantsMotion: true, wantsOffice: false }, undefined, undefined]);
	});

	test('knows a request for a presentation or art for a post, and leaves a presentation layer alone', () => {
		const wants = (text: string) => !!classifyIntent(text, 'agent').wantsMotion;
		assert.deepStrictEqual([
			'Make a pitch deck for Morrow', 'create a presentation about our Q3 results', 'slides for my talk on Rust', 'build it with reveal.js', 'graphic art for an X post about the release', 'a babylon.js scene of a harbour',
		].map(wants), [true, true, true, true, true, true]);
		assert.deepStrictEqual(['refactor the presentation layer of the app', 'the slides component flickers on hover', 'why is the deck of cards shuffled twice?'].map(wants), [false, false, false]);
	});

	test('a new deck is built on reveal.js, and the bar says what is redone', () => {
		const deck = motionGuide('deck') ?? '', bar = motionGuide('bar') ?? '', post = motionGuide('post') ?? '';
		assert.ok(/reveal\.js/.test(deck) && /template "deck"/.test(deck) && /only when the user names PowerPoint/.test(deck) && !/python-pptx/.test(deck));
		assert.ok(/data-ground/.test(deck) && /motion_render check/.test(deck) && /\.pdf/.test(deck));
		assert.ok(/Redone on sight/.test(bar) && /Rounds are not optional/.test(bar) && /Say what you cannot reach/.test(bar) && !bar.includes('# The motion kit'));
		assert.ok(/[Tt]emplate "post"/.test(post) && post.includes('# The motion kit'));
		assert.deepStrictEqual(['deck', 'post'].map(name => (MOTION_TEMPLATES as readonly string[]).includes(name)), [true, true]);
	});

	test('keeps creative standards short, separate, and with the kit only where they draw', () => {
		assert.ok(CREATIVE_STANDARD_TOPICS.every(topic => MOTION_GUIDE_TOPICS.includes(topic)));
		// One standard is one read: none may grow into a manual.
		assert.ok(CREATIVE_STANDARD_TOPICS.every(topic => { const length = motionGuide(topic, { kit: false })?.length ?? 0; return length > 900 && length < 5200; }));
		assert.ok(!motionGuide('direction')?.includes('# The motion kit') && !motionGuide('type')?.includes('# The motion kit') && motionGuide('poster')?.includes('# The motion kit'));
		// A chat that has the kit's functions is not sent them again.
		const again = motionGuide('poster', { kit: false });
		assert.ok(again && !again.includes('# The motion kit') && again.length < motionGuide('poster')!.length - 4000);
		// The framework is a default the agent may leave, and says so.
		assert.ok(/or keep it and say why/.test(motionGuide('direction') ?? '') && /Never write a planning document/.test(motionGuide('direction') ?? ''));
	});

	test('knows the paper a page is meant for', () => {
		assert.deepStrictEqual([paperOf(1240, 1754).name, paperOf(1754, 1240).name, paperOf(1275, 1650).name, paperOf(624, 1324).name, paperOf(1200, 1200).name], ['A4', 'A4 landscape', 'Letter', 'DL', '203 x 203 mm']);
		assert.ok(Math.abs(paperOf(1240, 1754).width - 8.268) < 0.01 && Math.abs(paperOf(1754, 1240).width - 11.693) < 0.01);
	});

	test('judges what a lookup opens and writes', () => {
		assert.deepStrictEqual([
			hostToolSandboxUse('motion_assets', { op: 'look', urls: ['https://a.example/x'] }), hostToolSandboxUse('motion_assets', { op: 'find', kind: 'model', query: 'vase' }),
			hostToolSandboxUse('motion_assets', { op: 'get', kind: 'model', id: 'vase' }), hostToolSandboxUse('motion_assets', { op: 'capture', url: 'http://localhost:3000', out: 'shots/a.png' }),
		], [
			{ kind: 'browser', urls: ['https://a.example/x'], writes: ['.motion'] }, { kind: 'browser', urls: ['https://api.polyhaven.com/'], writes: [] },
			{ kind: 'browser', urls: ['https://api.polyhaven.com/'], writes: ['assets'] }, { kind: 'browser', urls: ['http://localhost:3000'], writes: ['shots/a.png'] },
		]);
	});

	test('judges what each call reads and writes', () => {
		assert.deepStrictEqual([
			hostToolSandboxUse('motion_render', { path: 'a.html', kind: 'check' }), hostToolSandboxUse('motion_render', { path: 'a.html', kind: 'video' }), hostToolSandboxUse('motion_render', { path: 'a.html', kind: 'image', out: '/x/b.png' }),
			hostToolSandboxUse('motion_open', { path: 'a.html' }), hostToolSandboxUse('motion_open', { path: 'a.html', template: 'film' }),
		], [
			{ kind: 'writes', reads: ['a.html'], writes: [] }, { kind: 'writes', reads: ['a.html'], writes: ['a.mp4'] }, { kind: 'writes', reads: ['a.html'], writes: ['/x/b.png'] },
			{ kind: 'writes', reads: ['a.html'], writes: [] }, { kind: 'writes', reads: ['a.html'], writes: ['a.html'] },
		]);
	});

	test('has a guide for every topic, with the kit where it is needed', () => {
		assert.ok(MOTION_GUIDE_TOPICS.every(topic => (motionGuide(topic)?.length ?? 0) > 500));
		assert.ok(motionGuide('film')?.includes('# The motion kit') && !motionGuide('deck')?.includes('# The motion kit'));
		assert.strictEqual(motionGuide('constructor'), undefined);
		assert.strictEqual(motionOutput('/p/a.b/film.html', 'video'), '/p/a.b/film.mp4');
	});

	test('a note from the film player tells the agent the file, the moment, the point and the checks', () => {
		assert.strictEqual(filmTime(68.5), '1:08.50');
		const moment = filmNoteBlock('/p/pulse.html', 'pulse', { t: 0.4, x: 0.25, y: 0.5, beat: 'hook', flags: ['Hook 1.7 s: too long'] });
		assert.strictEqual(moment.label, 'pulse \u00b7 0:00.40');
		assert.ok(moment.payload.startsWith('<film_moment file="/p/pulse.html" time="0.40" beat="hook" point="25% from the left, 50% from the top">'));
		assert.ok(moment.payload.includes('- Hook 1.7 s: too long') && moment.payload.includes('with the point marked') && moment.payload.endsWith('</film_moment>'));
		const stretch = filmNoteBlock('/p/pulse.html', 'pulse', { t: 1, range: [1, 2.5] });
		assert.strictEqual(stretch.label, 'pulse \u00b7 0:01.00\u20130:02.50');
		assert.ok(stretch.payload.includes('from="1.00" to="2.50"') && !stretch.payload.includes('point=') && stretch.payload.includes('same stretch') && stretch.payload.includes('start, the middle and the end'));
		const picked = filmNoteBlock('/p/pulse.html', 'pulse', { t: 1, range: [1, 2.5], about: 'text layer "pulse"' });
		assert.ok(picked.payload.includes('Picked in the player: text layer "pulse".') && picked.payload.includes('picture is that frame'));
	});
});
