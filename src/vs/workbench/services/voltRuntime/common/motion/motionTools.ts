/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';
import { MOTION_GUIDE_TOPICS } from './motionGuides.js';

/**
 * The motion_* tools: films, stills and Three.js scenes made from code, drawn frame by frame in Volt.
 * Three tools with short descriptions, because every chat pays for them; how to use the kit and how to
 * make the result look good is behind motion_guide.
 */
export const MOTION_GUIDE_TOOL_NAME = 'motion_guide';
export const MOTION_OPEN_TOOL_NAME = 'motion_open';
export const MOTION_RENDER_TOOL_NAME = 'motion_render';
export const MOTION_ASSETS_TOOL_NAME = 'motion_assets';
export const MOTION_TOOL_NAMES = [MOTION_GUIDE_TOOL_NAME, MOTION_ASSETS_TOOL_NAME, MOTION_OPEN_TOOL_NAME, MOTION_RENDER_TOOL_NAME] as const;
export const MOTION_ASSET_OPS = ['look', 'find', 'get', 'capture'] as const;

export function isMotionToolName(name: string): boolean {
	return (MOTION_TOOL_NAMES as readonly string[]).includes(name);
}

/** Working starting points in the kit (`kit/templates/<name>.html`). */
export const MOTION_TEMPLATES = ['film', 'launch', 'demo', 'deck', 'product', 'shot', 'cards', 'post', 'brochure', 'poster', 'hero', 'still', 'mechanism', 'world', 'game'] as const;

/** Where a still is seen: `check` measures type and layout against it. */
export const MOTION_CHECK_USES = ['feed', 'print', 'screen'] as const;

export const MOTION_RENDER_KINDS = ['sheet', 'check', 'image', 'video', 'play', 'site'] as const;
export type MotionRenderKind = typeof MOTION_RENDER_KINDS[number];

const PATH = { type: 'string', description: 'The .html file, absolute or relative to the project. Files beside it (images, recordings, sounds, .glb) are reached by relative links.' };
const TIME = { type: 'number', description: 'Seconds.' };

export const MOTION_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: MOTION_GUIDE_TOOL_NAME,
		title: 'Read craft guide',
		group: 'visuals',
		description: 'Volt\'s creative standards, one short topic at a time: what makes each kind of work look like a studio made it, and how to produce it here. `direction` first for any creative job (how much process a job needs, the hook, what to check), `bar` before you hand anything over (what is accepted and what is redone). By discipline: `ad`, `brand` (logo, identity), `post` (graphic art for X and feeds), `brochure` (print, PDF), `poster` (art, covers, wallpapers), `infographic` (diagrams), `type`, `color`. By medium: `film` (video, promo, animation), `demo`, `cards` (social sets), `product`, `world`, `game` (Three.js, Babylon.js), `still`, `site`, `deck` (presentations, on reveal.js), `document`, `sheet`; `kit` lists every function. Numbers and reasons, not rules: do better where you can.',
		inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: [...MOTION_GUIDE_TOPICS] } }, required: ['topic'] },
	},
	{
		name: MOTION_ASSETS_TOOL_NAME,
		title: 'Looked up references',
		group: 'visuals',
		description: 'Real things for films, images and decks. `look`: open pages you found by web search (`urls`: product pages, reviews, portfolios) and SEE their largest photos in one picture: do this before modelling or drawing any real object, to copy how it is built, what it is made of and how light behaves on it (to study, never to publish). `find` + `get`: a free CC0 library of 3D models, scanned materials and photographed light (`kind`, `query`; then `id`). `capture`: a site or running app as a sharp picture with the places of its parts, for a demo film or a mockup.',
		inputSchema: {
			type: 'object',
			properties: {
				op: { type: 'string', enum: [...MOTION_ASSET_OPS] },
				urls: { type: 'array', items: { type: 'string' }, description: 'look: up to 8 pages.' },
				kind: { type: 'string', enum: ['model', 'material', 'light'], description: 'find, get.' },
				query: { type: 'string', description: 'find: a few words, e.g. "walnut veneer", "ceramic vase", "studio softbox".' },
				id: { type: 'string', description: 'get: an id from find.' },
				detail: { type: 'string', enum: ['1k', '2k', '4k'], description: 'get: texture size, default 2k.' },
				url: { type: 'string', description: 'capture: the page.' },
				parts: { type: 'array', items: { type: 'string' }, description: 'capture: CSS selectors whose places you need. Default: headings, buttons, links and fields.' },
				width: { type: 'integer' }, height: { type: 'integer' },
				scale: { type: 'number', description: 'capture: default 3.' },
				full: { type: 'boolean', description: 'capture: the whole page.' },
				dark: { type: 'boolean', description: 'capture: dark mode, or light with false.' },
				out: { type: 'string', description: 'get: folder, default assets/. capture: the .png, default assets/<host>.png.' },
			},
			required: ['op'],
		},
		approvalInReadOnlyModes: 'downloads files',
	},
	{
		name: MOTION_OPEN_TOOL_NAME,
		title: 'Opened film',
		group: 'visuals',
		description: 'Show a film or scene beside the chat, live: a player with a timeline, or the scene itself to play. With `template` and a path that does not exist yet, it first writes a complete working example there for you to change (film: a product story in type and UI; launch: a 13 s ad; demo: a screen walked through by a pointer; deck: a presentation on reveal.js with a design system, lit grounds and charts; product: any object photographed with real light, for films, decks and cards; shot: the same for a thing that glows; cards: a swipeable set for X, LinkedIn or Instagram; post: one component on drawn light, for an X post; brochure: printed pages as a PDF; poster: one picture with one subject; hero: an engraved hero section; still: a UI on light; mechanism: parts that move, drawn not traced; world: land and sky; game: something to drive).',
		inputSchema: { type: 'object', properties: { path: PATH, template: { type: 'string', enum: [...MOTION_TEMPLATES] }, at: { ...TIME, description: 'Open at this second, paused.' } }, required: ['path'] },
		approvalInReadOnlyModes: 'writes a file',
	},
	{
		name: MOTION_RENDER_TOOL_NAME,
		title: 'Rendered film',
		group: 'visuals',
		description: 'Draw a film or scene and see it. The page declares film({ duration, seek(t), score(s) }), or is any page: its clock is then stepped frame by frame. `sheet`: labelled frames in one picture (`times`, or `count` spread out): look after every change. `check`: measures what eyes miss. A deck is read slide by slide and as a whole (rhythm, titles, pictures); a film is read whole (type that cannot be read in time or against its ground, jumps, frozen parts, one speed, broken loops, sounds that miss their mark); a still, card set or page gets a design review for where it is seen (`use`, `slices`: type too small there, weak contrast, words on a cut or at the edge, no hierarchy, too many colours or words, filler). `image`: one moment as a PNG at `scale`, or pages as a PDF with `out` ending .pdf (a deck: every slide, as a PDF or numbered PNGs; `at` picks one slide, counted from 0). `video`: H.264 with motion blur and sound, a few seconds of work per second of film; `draft: true` is quick. `play`: runs a game or scene for real with `script` steps, returns pictures and frame times. `site`: a folder with everything in it that runs on any web host. Fix what check lists before the final render, or keep what the design means and say why. A long render keeps going: call again with its `job`.',
		inputSchema: {
			type: 'object',
			properties: {
				path: PATH,
				kind: { type: 'string', enum: [...MOTION_RENDER_KINDS] },
				times: { type: 'array', items: { type: 'number' }, description: 'sheet: the seconds to draw. One gives that frame large.' },
				count: { type: 'integer', description: 'sheet: how many frames, spread evenly. Default 9, at most 24.' },
				at: { ...TIME, description: 'image, check: the second; in a deck, the slide (0 is the first).' },
				use: { type: 'string', enum: [...MOTION_CHECK_USES], description: 'check of a still: where it is seen. feed (default; cards, ads, posts), print (brochure, poster on paper), screen (slide, site, wallpaper).' },
				out: { type: 'string', description: 'image, video, site: where to write. Default: beside the page, same name. image: .png, or .pdf for pages to print.' },
				slices: { type: 'integer', description: 'image: cut into this many pictures side by side (a card set drawn as one wide picture): card-1.png, card-2.png ...; pages of the PDF when out ends .pdf. check: how many the picture will be cut into.' },
				scale: { type: 'number', description: 'image: pixels per film pixel, default 2. video: default 1; 2 makes 4K of 1080p.' },
				from: TIME, to: TIME,
				fps: { type: 'number' },
				blur: { type: 'integer', description: 'video: moments blended into each frame. Default 8; 1 for none; 16 for very fast moves.' },
				draft: { type: 'boolean', description: 'video: no blur, smaller file.' },
				loudness: { type: 'number', description: 'video: LUFS, default -14.' },
				script: { type: 'array', items: { type: 'object' }, description: 'play: steps like { "at": 1, "down": "w" }, { "at": 3, "up": "w" }, { "at": 2, "press": "Space" }, { "at": 1, "click": [0.5, 0.6] } (0-1), { "at": 2.5, "shot": true }.' },
				seconds: { type: 'number', description: 'play: how long to run. Default 4.' },
				width: { type: 'integer', description: 'A page without film(): its size.' },
				height: { type: 'integer' },
				duration: { type: 'number', description: 'A page without film(): its length in seconds.' },
				job: { type: 'string', description: 'Wait for a render that is still going.' },
			},
			required: ['kind'],
		},
		approvalInReadOnlyModes: 'writes a file',
	},
];

/** Where a render goes when no place was given: `promo.html` -> `promo.mp4`. */
export function motionOutput(path: string, kind: MotionRenderKind): string {
	const base = path.replace(/\.[^./\\]+$/, '');
	return kind === 'video' ? `${base}.mp4` : kind === 'image' ? `${base}.png` : `${base}-site`;
}

/** What happened, in the fewest words that still let the agent act. */
export function describeSpeed(play: { readonly frames: number; readonly middle: number; readonly slow: number; readonly worst: number }): string {
	const fps = play.middle > 0 ? Math.round(1000 / play.middle) : 0;
	const verdict = play.slow > 34 ? 'It stutters: draw fewer or simpler things (scatter count, land detail, shadows, clouds steps, View sharpness).' : play.slow > 20 ? 'Mostly smooth; some frames are late.' : 'Smooth.';
	return `${fps} fps in the middle of ${play.frames} frames; one in twenty takes over ${play.slow.toFixed(0)} ms, the worst ${play.worst.toFixed(0)} ms (${verdict})`;
}

/** A second of a film as its player shows it: 0:08.22. */
export function filmTime(t: number): string {
	return `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
}

export interface IFilmNoteFacts {
	readonly t: number;
	readonly range?: readonly [number, number];
	readonly x?: number;
	readonly y?: number;
	readonly beat?: string;
	readonly flags?: readonly string[];
	/** The layer picked in the player's inspector. */
	readonly about?: string;
}

/**
 * A note from a film's player as the agent reads it: which file, which moment (or stretch), where on the
 * frame, the beat, what the player's checks said there; the user's words follow it. `label` is the chip.
 */
export function filmNoteBlock(file: string, name: string, note: IFilmNoteFacts): { readonly label: string; readonly payload: string } {
	const when = note.range ? `${filmTime(note.range[0])}\u2013${filmTime(note.range[1])}` : filmTime(note.t);
	const attributes = [
		`file="${file}"`,
		note.range ? `from="${note.range[0].toFixed(2)}" to="${note.range[1].toFixed(2)}"` : `time="${note.t.toFixed(2)}"`,
		...(note.beat ? [`beat="${note.beat}"`] : []),
		...(note.x !== undefined && note.y !== undefined ? [`point="${Math.round(note.x * 100)}% from the left, ${Math.round(note.y * 100)}% from the top"`] : []),
	];
	const lines = [
		`<film_moment ${attributes.join(' ')}>`,
		...(note.about ? [`Picked in the player: ${note.about}.`] : []),
		...(note.flags?.length ? ['What the player\'s checks said here:', ...note.flags.map(flag => `- ${flag}`)] : []),
		`${note.range && note.x === undefined && !note.about ? 'The attached picture shows the start, the middle and the end of that stretch, left to right' : `The attached picture is that frame${note.x !== undefined ? ', with the point marked' : ''}`}. Change the film's page itself (a "volt-film-edits" block in it holds what the user changed by hand: keep what it does), then look at the same ${note.range ? 'stretch' : 'moment'} again (motion_render sheet with these times).`,
		'</film_moment>',
	];
	return { label: `${name} \u00b7 ${when}`, payload: lines.join('\n') };
}
