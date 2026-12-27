/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CREATIVE_STANDARDS, CREATIVE_STANDARDS_WITH_KIT, CREATIVE_STANDARD_TOPICS, CreativeStandardTopic } from './creativeStandards.js';

/** How each medium is produced with Volt's tools. What makes it good, by discipline, is in creativeStandards.ts. */
const PRODUCTION_TOPICS = ['film', 'demo', 'cards', 'kit', 'product', 'world', 'game', 'still', 'site', 'deck', 'document', 'sheet'] as const;
type ProductionTopic = typeof PRODUCTION_TOPICS[number];

/** What motion_guide returns. Facts and numbers an agent can act on; the look itself stays the agent's and the user's. */
export const MOTION_GUIDE_TOPICS: readonly MotionGuideTopic[] = [...CREATIVE_STANDARD_TOPICS, ...PRODUCTION_TOPICS];
export type MotionGuideTopic = CreativeStandardTopic | ProductionTopic;

const LOOP = `How to work: 1. motion_open with a template, or write the page. 2. motion_render sheet; look at every frame; name the three weakest things and fix them. 3. motion_render check; fix what it lists, or keep a thing the design means and say so. 4. sheet again around each cut and fast move (times 0.03 s apart). 5. video. 6. One look at the finished file with media_inspect. You see stills and numbers, not motion and not sound: tell the user which moments to watch and listen to.`;

const STUDY = `Study first, always, for anything that exists: search the web for 3-6 pages with good photos of the thing (makers, shops, reviews, a studio that shot it well) and call motion_assets look on them. Write down what you see before any code: proportions as numbers, the parts and how they meet, each material and its wear, where the light comes from, how bright parts fall off, the colour of shadows, what stands around it. Then build that, in your own design. Things drawn from memory come out as smooth balls with a painted highlight, and everyone sees it. Real materials, objects and light are free: motion_assets find and get.`;

const FILM = `# A film from code

A film is a function: seek(t) draws second t and nothing else. No timers, no state carried from the last frame, no Math.random (use rand(seed)). Then any frame can be drawn alone, blurred, checked and re-rendered.

${LOOP}

## Before any code, decide
- What the thing really looks like. ${STUDY}\n- The one thing it says, and to whom. If you need "and" to say it, cut something.
- The story in four beats, each a few words on screen: the problem as a question ("Another dead plant?"), the thing doing its job, the proof (a number, a before and after), the line and the mark on the brand's colour. One phrase at a time; a word may swap in place.
- The first frame: it is the thumbnail. Never black, never empty. The first second already shows the subject or asks the question.
- Close, then the whole: begin inside a detail (a dial, a corner, one number, soft focus beyond it) and pull back to show what it belongs to. The reverse for an ending.
- The last frame: what stays in the head. Decide it before the middle.
- Beats with times, in one object that picture and sound both read: const T = { hook: 0, turn: 1.8, proof: 3.2, end: 8 }. Pass that object itself (\`marks: T\`, not a copy): the user drags beats in the player, and the film follows only if its code reads them from there. A \`volt-film-edits\` script block in a page holds what the user changed by hand (moved, reworded, cut, look): never drop it; when you build one of its changes into the code, take that entry out of it.
- What carries the eye across each cut: a shape, a direction of movement, a colour. A cut in the middle of a fast move is invisible; a cut between two still pictures is a slideshow.
- What is real: use the user's own screens, copy, colours and logo (capture the site or app with the browser tools; stage.image and stage.video take the files). Never redraw their UI from memory. With nothing to go on, write a believable product: names, amounts and dates that belong together and add up, and change together when something happens. Filler ("First thing", "Feature 1", "Acme", three equal rows of nothing) makes everything around it look cheap; check rejects it.
- What happens on the screen. A screen that floats by says nothing: a pointer goes to one control, presses it, and the thing it promises happens while the camera moves in.

## Numbers
- Lengths: hook 0.5-1.2 s. A line of type stays (0.25 + 0.17 per word) s after it has arrived. A product screen needs 1.5-3 s. The end holds 1.5-2 s.
- Entrances 0.35-0.7 s, ease.glide. Exits 0.2-0.35 s, ease.in: things leave faster than they arrive. Camera moves 0.8-1.6 s, ease.swing. A whip between scenes: 0.25-0.35 s out, land within 0.1 s.
- Stagger words 0.05-0.08 s, letters 0.015-0.03 s, cards 0.06-0.1 s.
- Springs: { speed: 1.8, bounce: 0.12 } for windows, { speed: 2.4, bounce: 0.3 } for small lively things. Bounce above 0.45 is a cartoon.
- Type at 1080p: headline 90-150 px, weight 500-650, tracking -0.035 to -0.05. Nothing under 26 px. One line of 2-5 words at a time.
- Contrast between type and what is behind it: 3:1 at least, all the time it is up. Move the light of the surface away from the words.
- Camera: tilt cards 8-26 degrees, never all the same; keep a small handheld drift (3-6 px) so stills live.
- Speed is contrast. One thing moves fast, then everything rests. If all of it moves, nothing does.

## What the best product films do (from this year's launch films, studied frame by frame)
- One brand colour, one neutral ground, ink. The whole film. A second colour only where it means something (red = error).
- One phrase at a time, two or three words, 110-160 px, with ONE word in the accent or the bolder weight ("Diagnosis <b>ready</b>"). The words arrive letter by letter or word by word out of blur, and the last word of a phrase may swap in place.
- The interface is the hero, a piece at a time: a field alone in the frame, typed into; a button alone, pressed; the card that results, growing out of the button. Chips, rows and counters get the product's own soft tints. Never the whole screen at once until the end.
- The pointer is a character: it travels in a curve, slows in, presses (the control dips 2-3%), and the camera is already moving to what it caused.
- Real things in real depth: the phone, coin or card is 3D with soft focus on what is beyond, turning 20-40 degrees while its screen keeps playing. A room or an object photographed (or traced) behind the first question makes the product's world.
- A band of soft tone (Surface halftone, mesh or glow in the brand colour) at the foot or a corner of a pale frame is enough ground: most of the frame stays empty.
- Numbers count up to their value and stop on a tick; charts draw from zero in the order you would explain them.
- End card: the mark, the name set large, one line. Hold.

## Look
- Pick one light and one palette (four colours, dark to light) and stay in it. Colour changes should be scene changes.
- Behind type: a Surface (folds, silk, fluted, blinds, columns, glow, dunes, flow), not a flat fill and not a purple gradient. Change its light, angle or scale through the shot; swap the surface with a wipe on a beat.
- Depth: shadow under cards, blur on what is far or fast, \`smear\` along a whip, soft light crossing a panel as it turns (\`sheen\`; only while it moves, never a white stripe drawn over a still picture). Rendered motion blur does the rest.
- Shapes turn into the next thing instead of cutting: a bar grows into the panel, a dot into the button, the last word into the logo.
- Avoid: everything fading in and sliding up, floating particles, neon glows, emoji, a logo spinning, text that says what the picture shows.

## Sound
Write score(s) with the same T. Realistic first: hear the place (s.air), then what touches (s.hit with the right material, s.click, s.rustle), then what passes (s.whoosh, its middle on the fastest frame: start it dur/2 early). Music last and little: one held chord of s.strings per scene, or s.bass with s.drum when the cut has a pulse; s.piano for the last chord. No beeps, no arpeggios, no row of equal short notes: that is the sound of a phone and of generated video, and check reports it. Vary loudness and spacing by hand; leave 0.3-0.5 s of near silence before the biggest moment. If the user has music or a voice, s.file it and put only impacts on top. Export lands at -14 LUFS by itself.

## Formats
1920x1080, 1080x1920 (keep the top 220 px, bottom 420 px and right 120 px free of words: apps cover them), 1080x1080. 60 fps for design work, 24 for story. Footage and several clips on one timeline: studio_* tools; a rendered film can be a clip there.`;

const KIT = `# The motion kit

Import what you need; nothing to install and no network. The page is plain HTML with <script type="module">.

import { film, ease, key, span, spring, pulse, arc, squash, lerp, clamp, remap, rand, noise, fbm, ridge, handheld, bezier } from 'volt/motion.js';
import { Stage, reveal } from 'volt/stage.js';
import { Surface, palettes, looks } from 'volt/surface.js';
import { appWindow, icon, avatar, line } from 'volt/ui.js';
import { Studio, materials, box, turned, cut, gear, grain } from 'volt/studio.js';
import { World, skies, conifer, palm, bush, grass, rock } from 'volt/world.js';
import { Keys, run, Chase, follow, live } from 'volt/play.js';
import * as THREE from 'three'; and 'three/addons/...' (0.180: loaders, postprocessing, geometries, utils, controls ...)

## motion.js
film({ stage | canvas + width + height, duration, fps: 60, loop, marks: T, seek(t), score(s) })
span(t, a, b) 0-1 between two times. key(t, [[0, v0], [1.2, v1, ease.glide], ...]) keyframes for numbers or lists. spring(t - start, { speed, bounce }) 0 to 1. pulse(t, at, attack, release). arc(k, y0, y1, height) a throw. squash(h) the width that goes with a height.
ease: linear, in, inQuint, inExpo, out, outQuint, outExpo, inOut, inOutQuint, inOutSine, outBack, glide (arrive), swing (camera), whip (cut on motion).
rand(...seeds) 0-1, noise and fbm (x, y, z) -1..1, ridge(x, y) 0-1 mountains, handheld(t, amount) [x, y, z].

## stage.js: type, HTML, pictures and recordings as layers in front of one camera
const stage = new Stage({ width: 1920, height: 1080, finish: { grain: .035, vignette: .12, bloom: 0, aberration: 0, exposure: 1, contrast: 1, saturation: 1 } });
Make layers once (await):
	stage.text('One <em>line</em>', { size, weight, font, color, tracking, leading, width, align, split: 'word' | 'char' | 'line' })
	stage.html('<div class="card">...</div>', { width, height, shadow: { y, blur, opacity, radius } })   the page's CSS applies; draw real UI here
	stage.image('shot.png', { width, radius, shadow })   stage.video('take.mp4', { width })   stage.drawing(w, h) then layer.draw(ctx => ...)
	stage.html(markup, { on: screen }) lays a part on another layer: at({ x, y }) is then in that layer's pixels from its top left, and it moves with it. Give elements an id and read layer.spots.<id> { x, y, width, height } to place parts, the pointer and the camera. stage.cursor({ on: screen, hand }) is a pointer.
Fonts in the kit: Inter, Inter Tight, Archivo (font-stretch 62-125%), Bricolage Grotesque, Anton, Instrument Serif, Geist Mono. Your own @font-face works.
In seek(t): stage.begin(t); stage.look({ x, y, zoom, rotateX, rotateY }); stage.paint(surfaceOrView, { opacity, wipe: { at: 0-1, angle, soft }, ...its options }); layer.at({ ... }); return stage.draw({ bloom });
layer.at({ x, y, z, scale, rotate, rotateX, rotateY, opacity, blur, smear: [x, y], bend, sheen: 0-1, dim, tint, crop: [l, t, r, b], wipe: { at, angle, soft }, anchor, each: (i, n, part) => ({ x, y, blur, opacity, scale, rotate, tint }) })
	Pixels from the middle of the frame, y down, degrees. What is not asked for with at() is not drawn. Later calls draw over earlier ones. z moves toward the camera.
reveal(t, { at, out, each: .055, dur: .7, y: .5, x, blur: .16, scale, rotateX, from: 'start' | 'end' | 'middle' }) makes an \`each\` that brings words in and takes them away.

## ui.js: product screens at the finish of a shipped app
appWindow(body, { width, height, title, dark }); inside .ui (add "dark"): .side > .item(.on) with icon('receipt-text') and span.right counts, .main, h1/h2/small, .row, .card, .stat, .button(.primary | .dark1), .chip(.good | .warn | .bad), .table with .head and .end cells, .field, .toggle(.off), kbd, .avatar; .ui.menu (.item, .off, hr, small), .ui.toast. icon(name) is any lucide.dev icon; avatar('Ines Okafor'); line([values], { width, height, color }). Sizes are real (13 px type): make layers with scale 3 to 4 and show them at 1.5 to 2.4.

## surface.js: what stands behind
new Surface(look, { colors: 'ember' | [dark, mid, bright, light], angle, scale, light: 0-1, amount, detail, spread, shift, speed, offset })
looks: folds, silk, ribbon (amount 0 on dark, 1 on light), strands, fluted, blinds, columns, glow, dunes, flow, rays (shafts of light from above; words stand low, in the dark), mesh (a lit gradient with one bright sweep), hills (a hazy horizon), window (sun through panes on a wall), halftone (tone printed in dots; amount 1 on paper, 0 on dark), paper, plain. palettes: ember, dusk, forest, bone, coral, ice, plum, citrus, graphite, ultraviolet. Any option can change per frame in stage.paint. stage.paint(surface, { box: [left, top, right, bottom] }) (0-1) keeps it to a part of the frame: a picture on a page.

## device.js: screens in the things that hold them
import { phone, browser, guides, mark, cap } from 'volt/device.js'; phone(html, { light, on: statusColour }) holds a 390x852 screen; browser(html, { width, height, address, dark }). guides(ctx, [[x1, y1, x2, y2]], { k: 0-1, style: 'dash' | 'gauge' | 'ring', color }), mark('text', colour), cap('K').

## trace.js, assets.js, engrave.js
import { Shot, Traced } from 'volt/trace.js'; import { model, material, hdri } from 'volt/assets.js'; import { Engraving } from 'volt/engrave.js';
const shot = await new Shot(studio, { from, to, mm, samples: 420, zoom: 1.2, lights: { lamp: on => globe.set(on ? 1 : 0), room: on => { studio.traceRoom = on ? .3 : 0; } } }).expose(stage); then stage.paint(shot, { lamp: [1, '#fff3e2'], room: [.3, '#7f9bff'], zoom, x, y }).
studio.opal(geometry, { power, source, satin }) returns { mesh, set(level) }. view.useLight(await hdri(url), { strength, turn, seen }). view.engraving = new Engraving({ line: 5, dark: 1, outline: .6, fade, accent: [mesh], color }): paint it over a white Surface 'plain'.
In a page, import maps cover 'three', 'three/addons/' and 'volt/'. Traced materials: no clearcoat over textures; emissive meshes light the scene.

## deck.js: presentations on reveal.js (topic deck)
import { deck } from 'volt/deck.js'; await deck({ style: 'noir' | 'paper' | 'editorial' | 'swiss' | 'dusk', accent, name, reveal: { ...any reveal.js option } }) returns the Reveal instance. 'reveal.js' and 'reveal.js/plugin/notes.mjs' (highlight, math, zoom, search) import too.

## Babylon.js
import * as BABYLON from 'babylon'; (9.40, whole core, offline). A page that uses it is rendered by stepping its clock: draw from performance.now(), not from frame counts; await scene.whenReadyAsync() before the first frame; create the Engine with preserveDrawingBuffer: true. The kit's Stage, Surface, World and Shot are Three.js: choose Babylon when the user asks for it or the scene needs its physics, node materials or GUI.

## view.js, studio.js, world.js: 3D
Both are Views: view.shoot([x, y, z], [look x, y, z], { mm, roll }), view.focusOn(point, 0-1), view.grade = { exposure, contrast, saturation, warmth, vignette, grain }, view.scene, view.camera. In a film: stage.paint(view). On its own: view.show(); view.present(t).
Studio({ paper: '#d9d4ca' | null, size, mm: 85, key, fill, rim, warm }) with studio.add(geometry, 'steel' | materials.glass({ ... }), { at, turn, parent }).
	materials: steel, brushed, black, gold, brass, copper, glass, frosted, plastic, gloss, rubber, ceramic, clay, fabric, wood, glow. geometry: box(w, h, d, radius), turned([[r, y], ...]), cut(shape => ..., depth, bevel), gear(teeth, radius).
World({ sky: 'noon' | 'morning' | 'golden' | 'dusk' | 'storm' | 'desert' | 'night', sun: { height, turn }, mist: { top, thick }, clouds: 28 | false, shadows: 90, mm })
	world.at(t, focusPoint) every frame, after shoot. world.land((x, z) => y, { size, detail, at, grass, dry, rock, sand, snow, earth, bare: (x, z) => 0-1, sandBelow, snowAbove, steep, ripples }) returns { height, normal }.
	world.ocean({ waves, choppy, deep, shallow, foam, depth: height, shore }), world.surface(x, z, t) gives { y, normal } for things that float.
	world.scatter(...conifer(), { count, area, at, land, size: [a, b], steepest, sway, where: (x, z) => bool }) also palm, bush, grass, rock. world.add(object3D). world.particles({ rate, life, from: (born, seed) => [x, y, z], speed, gravity, size, tint, opacity, glow }) then .at(t).

## play.js: scenes someone plays
const keys = new Keys(); run({ keys, step(dt) { physics }, draw(t, dt) { camera; view.present(t) } }); new Chase(world, { back, up, mm }).update(dt, { at, heading, speed, floor }); live().play(s => s.hit(0, { of: 'wood', weight: 1 })).

## sound (score(s), seconds)
s.hit(t, { of: 'body' | 'wood' | 'metal' | 'glass' | 'plastic' | 'cloth' | 'stone', weight: 0-1, hard: 0-1, level, pan }), s.click(t, { bright }), s.rustle(t, { dur }), s.whoosh(t, { dur, level, pan: [from, to] }), s.riser(t, { dur }) ends at t + dur, s.air(t, { dur, tone: 200 room | 500 wind | 900 sea, level }), s.strings(t, ['D3', 'A3', 'F4'], { dur, level, bright }), s.piano(t, 'A3' | [chord], { soft, dur }), s.bass(t, 'D1', { dur }), s.drum(t, 'kick' | 'tom' | 'snare' | 'rim' | 'shaker' | 'hat', { level }), s.duck(t, dur), await s.file('voice.mp3', t, { level }), for (const { at, index, beat, bar } of s.beats({ bpm, from, to, per }))`;

const PRODUCT = `# A product shot or product film in Three.js

${STUDY}

${LOOP}

- Template "product" (a metal grinder: window, strip, room) or "shot" (a lamp that glows) is the standard: path-traced light. Every picture of a product that goes into a deck, a card or a film is a Shot; a drawn Studio frame looks like a toy next to it. One picture: one Shot, then motion_render image. new Shot(studio, { from, to, mm, samples, zoom, lights: { lamp: on => ..., room: on => ... } }) traces each light once from a fixed camera (about a minute each, cached); stage.paint(shot, { lamp: [level, colour], room: 0.3, zoom, x, y }) then dims, colours and mixes them on every frame for nothing. Sunrise, a lamp being dimmed, a logo switching on: change the levels. Two or three Shots are two or three camera positions; cut between them. A camera that travels, or parts that turn (template "mechanism" is drawn): view.tracing = new Traced({ samples: 160 }), seconds per frame, or the drawn Studio.
- Things that glow: studio.opal(geometry, { power, source }) is lit glass. It is even over its whole face, warmer at the rim; never paint a bright spot on it. Its light must fall on what is around: put a table, a wall and one or two real objects near it.
- Lights for a thing that does not glow, three faders: a large RectAreaLight as the window, high left (about 1 x 2 units, 2 units away); a narrow strip behind right for the edge; studio.traceRoom at 0.1-0.2. Never one lamp from the front. On metal the window must be large and end softly: a hard white block on the body means it is too close or too strong.
- The place of the subject is chosen with the camera's to, looking past it: the finished picture can only slide as far as its zoom.
- No depth blur on the subject. Traced pictures are sharp all through.
- Materials decide it: scanned wood, plaster, linen, metal from motion_assets (material('assets/walnut_veneer', { repeat, roughness, color })), a model or two as company (vase, books, a cup), a photographed studio for reflections (view.useLight).
- Metal and glass show what is around them. If steel goes black it reflects a dark floor: tilt it to the light, or give it a bright card. Black paper (paper: null) needs rim and key up.
- Lens 70-135 mm. The subject fills at least a third of the frame. One slow push (8-12% over the shot).
- Wear makes it real: a little dust, fingerprints on gloss, fine scratches, uneven roughness (grain() on roughness). A perfect surface is a render.
- A familiar thing in an unexpected material is the hook (a cursor as clear moulded hardware with a small red display). One such idea, built seriously.
- Where it stands: a wooden table by a window with long shadows and a cup out of focus says more than a grey sweep. A set of variants laid out in rows is the closing picture.
- Nothing real has a sharp edge: box(), turned() and cut() bevel. Three sizes of detail: the shape, its parts, the small honest things (a cord, a seam, a screw, a label, the gap where parts meet). Without the third size it is a toy.
- Exposure: the subject may be bright, never a flat white hole; the darkest corner still holds something.
- Mechanisms: work positions out from how it moves (gears by tooth count, hinges by angle). Exploded views travel along one axis, 0.06-0.1 s apart, and land with their own sounds.
- Labels and copy are stage.text beside the thing, in the empty part of the frame.
- Check large (sheet with one time): contact shadows, parts through each other, the edge of the table, noise in dark areas (more samples).`;

const DEMO = `# A demo film from a product's own screens

${LOOP}

1. Get the real screens: motion_assets capture on the running app or site (scale 3; ask for the parts you will visit), or the user's screenshots. Several states: before, the menu open, after. Never redraw their product. The page's own typeface and colours come with the picture.
2. One promise per film ("one link, nobody signs up"), 6-12 s, one path: the pointer goes to a control, presses it, the promised thing happens, the camera is already there. Template "demo" does exactly this.
3. Put the picture in browser('<img src="app.png">', { address }) or phone('<img ...>'), with { scale: 4 }. A place in the page is (x, y + 44) in the browser frame, (x + 14, y + 14) in the phone. Lay what changes over it with { on: screen }.
4. Camera: rest wide 0.8 s; move 0.8-0.9 s with ease.swing to 1.9-2.6 times; hold while something is read; never move and change at once. The pointer leads the camera by 0.1 s. It moves in a slight curve and slows into the target.
5. Explain with one mark at a time: guides(ctx, lines, { k, style: 'dash' | 'gauge' | 'ring' }) drawn on stage.drawing(w, h, { on: screen }), and mark('12 px all around'). Before and after: same frame, same crop, the count that changed.
6. Words in one place for the whole film: a title above, or one pill at the foot. 2-5 words, a number if there is one.
7. Ground: a quiet Surface (ribbon amount 1, plain, silk in pale greys), never busier than the screen.
8. Sound: the click of the press, a soft wood tap when a state lands, room air. No music needed.`;

const CARDS = `# A set of cards for X, LinkedIn or Instagram (a single ad: topic ad; print: topic brochure)

${STUDY}

- Draw the whole set as ONE wide picture and cut it: Stage width = card width x count, then motion_render image with slices: count. What crosses a cut (a device, a line, a colour field) runs on in the next card and makes people swipe. Template "cards".
- Sizes: X 4 at most, shown as a grid: 2 or 4 cards at 1080x1350 or 1600x900. LinkedIn and Instagram: 1080x1350, up to 10. Single ad 1080x1080, 1080x1350, 1200x628. Story 1080x1920. A4 brochure: canvas_render document pages, or Stage 1240x1754 per page with slices for a fold.
- Card one is the hook and must work alone in a feed: a question, a number, a claim that needs the next card, or one striking picture. People decide there.
- One idea per card. 1: the promise and the thing, readable at thumbnail size (type 100 px or more on 1080). 2: how, close up. 3: proof or range. Last: one line and where to go. Same header (mark left, 2 of 4 right), same margins (56-72 px), same baseline for headlines through the set.
- Scale is the design: one very large thing per card, cut by an edge, against small quiet type. Not three equal boxes.
- Colour: one field colour and paper; the accent once per card. Real type (Inter Tight 550, tracking -0.05, line height 1).
- What is in it: the product traced (Shot), the interface as phone(...) or browser(...), an engraving (new Engraving on any model: white ground, ink lines, one accent part), or photographs the user gave. Icons all from icon(), one stroke width.
- Ads: one line, one picture, one action. The line says what changes for the reader, with a number if it is true.
- A series people save is a collection: one rule held through every card (same place for the title, same crop), one thing changed, numbered 01 / 10.
- Look at the wide picture, then at every slice at 300 px width: each must stand alone, and nothing important may sit within 40 px of a cut. motion_render check with slices set measures this. Writing that belongs to a pictured thing (a receipt, a ticket, a sign) gets data-ui on its element, so check reads it as picture and not as copy.
- Give the files in posting order and a caption for the post.`;

const WORLD = `# Land, sea and sky

${LOOP}

- Start with the camera and the light, then the land. Decide what is near, in the middle and far; without something near the lens there is no scale.
- The height function is the design: a ridge along a path, an island as a falling-off radius times ridge(), dunes as long sines warped by noise. Carve roads by lowering the ground along a curve and pass the same curve to \`bare\`.
- Sun low (10-25 degrees) and from the side or behind the subject gives form. Sun behind the camera is flat.
- Air is depth: skies carry haze; mist: { top, thick } fills valleys and hides the end of the world.
- One hero, two supporting shapes, then thousands of small things. Trees and grass in patches (noise in \`where\`), never even. Rocks half sunk.
- Everything touches: wheels raise particles where they are, boats sit on world.surface(), feet have shadows.
- Lens 24-35 mm and a camera 1-3 m above ground for speed; 85 mm from far away for size.
- Fast scenes: the camera lags, looks ahead, widens with speed; motion blur in films comes by itself.
- A film of a world is a journey with a scale that grows: a snowball at arm's length, then a slope, a forest, a town, the planet. Each shot is 2-4 s, each shows the subject larger or the world wider than the last, and each cut lands on movement. Write the shots as a list with their camera before any code.
- The camera lives at the subject's size: a few centimetres above ground for an insect (grass blades become trees, 14-20 mm, things brushing the lens out of focus), on the creature's back for a rider, far and long for the reveal. Something always passes close to the lens.
- Density sells it: thousands of instanced small things (stones, blades, debris, flakes) with variation in size, turn and tint, dust or spray where anything touches ground, particles in the air catching the light, haze that takes the far half of the frame. A clean empty plane is a demo.
- Light from low and behind (golden or dusk), long shadows toward the camera, a bright rim on the subject; one warm and one cool. Night scenes keep one saturated source (a red moon) and its colour on every edge.
- Built things are assemblies: a creature or machine is 20-60 parts with joints that move by rule (legs in gait order, wheels by distance travelled, wings by speed), never one mesh sliding.
- Three.js through the kit's World is the default. Babylon.js is in the kit too (import * as BABYLON from 'babylon') for when the user asks for it or the scene wants its physics or node materials.
- Cost: land detail 500-800, scatter up to 4,000 trees and 60,000 tufts, one ocean. motion_render play tells the frame time.`;

const GAME = `# A scene someone plays

Work in this order, and run motion_render play after each step (with a script that plays it: keys down, a turn, a jump, shots): 1. Something moves under the keys and feels right on a flat plane. 2. The camera. 3. The world. 4. The goal, the risk, the end and starting again. 5. Sound and hits. 6. The screen: title, score, a pause, touch.

- Movement: accelerate, do not teleport. velocity += input * accel * dt; velocity *= exp(-drag * dt). Turn rate falls with speed. Jumps: gravity 20-30 m/s2 (more than real), higher on the way down; 0.1 s of grace after leaving an edge.
- Physics in run's step(dt) (120 a second), drawing in draw. Never tie speed to frames.
- Chase camera: back 6-9 m, up 2-3 m, lag 4-6, lens widens with speed; chase.hit() on impact.
- Every action answers within one frame, three ways: something moves, something sounds, something flies off (particles). A hit stops time for 0.05 s.
- What is dangerous and what is good must differ in shape and colour from 50 m away.
- First 10 seconds teach it without words: the first jump cannot be missed. Keys shown on screen until used once.
- Interface: 2-4 numbers at the edges, tabular figures, one accent, nothing in the middle. It must stay readable at noon and at night.
- 60 fps: instancing for anything repeated, pooled particles, shadows within 90 m, no new objects in the loop.
- Finish: it starts at once, it can be lost, it can be started again with one key, and nothing is in the console.
- Hand it over with kind "site": a folder that runs on any web host.`;

const STILL = `# A rendered image

A still is a film of one frame: film({ stage, duration: 1, seek() { ... } }), then motion_render image with scale 2-3. Exact type, real UI and light you control, where an image model would guess.

- Rendered objects: ${STUDY} Then template "product" for real light, or template "hero" for a pen engraving of any 3D model on white (new Engraving({ line, dark, outline, accent: [mesh] })), which sits well beside clean interface type.
- For a post that is one component on drawn light, read topic post and start from template "post".
- UI on light (menus, cards, panels): one component, 45-70% of the frame's width, dead centre or cut by one edge. Draw it as real HTML at its true size and set \`scale\` on the layer: icons from one set, 1 px borders at 6-10% white or black, radius outside = radius inside + padding, row height 34-40 at 14-15 px type, states that differ (one selected, one off, one hovered).
- Behind it: Surface 'fluted', 'folds', 'silk' or 'glow', in colours that are not in the component except the accent. Bright part away from the component's edge that needs to be read. Slight grain.
- Dark component on dark light, or white component on coloured light: contrast at the edge, plus a wide soft shadow (y 40, blur 90, opacity .35) and a hairline.
- A set: same component size and place, different surface angle and palette; one idea per image.
- Portrait 1410x1650 or 4:5 for feeds, 1600x1000 for sites, 1200x630 for link previews (type 64 px or more).
- Look at it at 25% size: the shape must still read.`;

const SITE = `# A website people remember

- One moment the scroll performs, said in one sentence before any code: "the peach is scanned as you scroll and becomes the next fruit". Everything else is calm around it.
- Content first: real words, real numbers with units, real pictures. Mark what is invented. No "Lorem", no fake logos or reviews.
- Type does most of the work: display clamp(3rem, 9vw, 11rem), tracking -0.03 to -0.05em, line height 0.88-1; text 16-19 px at 60-70 characters. Two families at most.
- A tinted ground (never pure #000 or #fff), one accent, one radius system. Pictures may break the grid; text does not.
- A first screen people keep: one full-bleed picture made for it (a macro photograph, a painted scene, a traced object, a lit Surface) with a small line low left, a tiny quiet navigation, and one action. Or one composed block of the brand colour holding the line, on paper. The name set very large and faint at the foot closes the page.
- Layout with intent: overlaps, an off-centre column, one huge thing and several small ones. Not three equal cards in a row, not a centred hero with two buttons.
- Motion: transform and opacity only, cubic-bezier(0.16, 1, 0.3, 1), 500-900 ms for entrances, 150-220 ms for hovers. One thing at a time asks for attention. Pin with position: sticky and drive from scroll progress; read scroll once per frame. prefers-reduced-motion shows everything, still.
- 3D in a page: the kit's View and World work on a canvas (motion_render site shows how the files fit); pause it off screen; a still picture first.
- States: hover, focus-visible, active, loading, empty, error. Keyboard reaches everything; contrast 4.5:1 for text.
- Phone is its own layout: 44 px targets, no sideways scroll, the subject still in frame.
- Check at 0, 20, 40, 60, 80 and 100% of the scroll on desktop and phone (browser_run with scroll steps and screenshots), the console, then name the three weakest things and fix them.`;

const DECK = `# A presentation that looks designed (on reveal.js)

A new deck is a web page on reveal.js (revealjs.com), not a .pptx: it presents full screen from Volt or any browser, exports a PDF, and can hold anything a page can (live charts, a Three.js scene, video). motion_open with template "deck" writes a complete ten-slide example and shows it live; change it. Make a .pptx (office_edit, one "deck" step) only when the user names PowerPoint, Keynote or Google Slides as the file they need.

## Story before slides
- Write the titles first, as sentences that say the point ("Savings grew every quarter as the fleet grew"), never the subject ("Growth"). Read only the titles: they must tell it all. 8 to 14 slides for a pitch; one idea each.
- Rhythm: never the same layout twice running. At least two slides in five give the eye one large thing (statement, number, quote, image, split). One or two slides are class "accent": the ones that must land.

## The page
<div class="reveal"><div class="slides"><section class="cover">...</section>...</div></div> and, in a module script: import { deck } from 'volt/deck.js'; await deck({ style, accent, name }).
- style: noir, paper, editorial (serif display), swiss, dusk. accent: the brand's colour; for a real brand, capture its site first (motion_assets) and take its colours and typeface. Any colour is a CSS variable: --ground, --ink, --accent, --on-accent, --display, --text.
- name: the small line at the foot of each working slide, with the slide number.
- A section's class is its layout: cover, statement (.say), number (.figure with <small> unit), split (text and a .pic that bleeds off three edges; add "left"), quote (blockquote, .by), image (a full picture, one line low left), close (.contact). A plain section holds a .label, an h2 and one of: ul.points (3-4 numbered rows of <b> and <span>), .cells (a bento: .cell, .wide, .tall, one .hot; .k label, .v value), .versus (two columns, the second wins), .chart (a figure and a .take), .steps, table (tr.on).
- In a title, <em> is the quiet half and <b> the one accent word. .label is the small line above; .lead the sentence below; .source the origin of a number.
- Charts are drawn from their numbers: <figure class="bars" data-values="3.1, 5.2, 6.9, 8.4" data-labels="Q1, Q2, Q3, Q4" data-unit="%" data-on="3">, <figure class="trend" data-values="..." data-other="..." data-labels="Jan, Jun, Dec">. The title is the conclusion; one bar is on; the figure to remember stands beside it in .take.
- reveal.js itself: class "fragment" (add "rise") shows a part on the next press; data-auto-animate on two neighbouring sections moves matching elements (same data-id) between them; <aside class="notes"> is what to say (S opens speaker view); nested sections go down. Use fragments to build a chart or a list in the order you would say it, not on every slide.

## Grounds and pictures: where it becomes premium
- data-ground="look palette" on a section draws lit, grainy light behind it: rays (shafts of light, for covers), mesh (a lit gradient, for a number or a statement), hills, window (sun through panes, for a quote), folds, silk, fluted, ribbon, glow, halftone, paper. Tune with data-angle, data-light, data-scale, data-amount, data-seed; data-colors="dark, mid, bright, light" for the brand's own. Ink turns light or dark by itself. Two to four grounded slides in a deck, all from one palette family; the rest stay on the plain ground so the lit ones count.
- 3 to 5 pictures made for THIS deck, in one light, before the slides are set: a product as a traced Shot (topic product), an interface captured into browser() or phone(), an engraving, a poster-like abstract. Render each at the size of its place (split 884x1080 at scale 2, image 1920x1080 at scale 2) and put it in <div class="pic"><img src="..."></div> or as data-background-image. A .pic may hold data-ground too when an abstract is right.
- No stock-looking filler, no clip art, no emoji, no icon beside every line.

## Numbers and words
- Every number has its source on the slide (.source); invented ones are called examples there and in your answer; the same number is the same everywhere; sums add up.
- Title 3 to 9 words. Points of 3 to 9 words, no full stops in fragments. Under 40 words on a slide besides its title. Nothing under 22 px.

## Look, check, hand over
1. motion_render sheet: every slide in one picture. Name the three weakest (a slide that repeats the last, an empty half, a picture that says nothing) and fix them. One slide large: times: [n + 0.5].
2. motion_render check: each slide measured for a room (type size, contrast on its ground, edges, words), and the deck as a whole (layouts repeating, titles that name a subject, too few pictures, bullet lists, missing notes). Fix what it lists, or keep a thing and say why.
3. motion_render image with out "name.pdf": the PDF, one slide a page (pictures, so text in it is not selectable). out "name.png" gives numbered slide pictures. kind "site" writes a folder that presents from any web host.
4. Tell the user: it is open beside the chat; arrows or space to move, F for full screen, S for notes, Esc for an overview.`;

const DOCUMENT = `# A document worth reading

- First page answers: what this is, what was found, what to do. A reader who stops there has the point.
- One type scale: title 26-30 pt, headings 15-18 and 12-13, text 10.5-11.5 pt at 1.4-1.5 line height, 60-75 characters a line. Space above a heading twice the space below. Real styles (Heading 1, 2), so the outline and contents work.
- Margins 22-28 mm; page numbers and a short running title; a heading never last on a page; tables do not break inside a row.
- Headings say the finding. Short paragraphs, first sentence carries it. Lists only for things that are a list.
- Tables: numbers right-aligned with the same decimals, units in the header, light rules between rows, no boxes. Totals in bold.
- Every number and claim has its source in a note or link; what is assumed is marked as assumed. Leave out what you could not verify, or say so.
- Look at every page as a picture before you hand it over: widows, orphan headings, tables cut off, links that lead nowhere.`;

const SHEET = `# A workbook someone can trust

- Separate what goes in from what comes out: Inputs (one cell per assumption, with unit, source and date), Data (raw, one header row, no blank rows, a real table), Calculations, Summary first in order. The summary has the answer, the 3-5 numbers that make it, and one chart.
- No number typed into a formula: it points to an input. The same formula across a row or down a column. Named ranges for what is used everywhere.
- Colour says what a cell is: inputs blue type, formulas black, links to other sheets green. One header fill. Everything else plain.
- Formats: thousands separators, the same decimals in a column, units in the header, negatives in brackets or red, dates as real dates. Numbers right, text left, headers as their column.
- Freeze headers, set column widths to the content, filters on data, print area and landscape for wide sheets. Hide gridlines on the summary.
- Checks built in: a row that sums to zero when things balance, a cell that says OK or what is wrong, data validation on inputs, conditional formats only for exceptions.
- Charts take ranges, never typed values; title is the conclusion; one axis.
- Before handing over: no #REF!, #DIV/0! or circular reference; change an input and see the answer move the right way; test zero, blank and a large value; read totals against the source.`;

const GUIDES: Readonly<Record<MotionGuideTopic, string>> = { ...CREATIVE_STANDARDS, film: FILM, demo: DEMO, cards: CARDS, kit: KIT, product: PRODUCT, world: WORLD, game: GAME, still: STILL, site: SITE, deck: DECK, document: DOCUMENT, sheet: SHEET };

const WITH_KIT: readonly string[] = ['film', 'demo', 'cards', 'product', 'world', 'game', 'still', ...CREATIVE_STANDARDS_WITH_KIT];

/** Whether the kit's functions belong with this guide: it is written against them. */
export function motionGuideUsesKit(topic: string): boolean {
	return WITH_KIT.includes(topic);
}

/**
 * The guide for a topic. The kit's functions come with every guide that is written against them, once:
 * a chat that has them already (`kit: false`) gets a line saying so instead of the same two thousand tokens.
 */
export function motionGuide(topic: string, options: { readonly kit?: boolean } = {}): string | undefined {
	const guide = Object.prototype.hasOwnProperty.call(GUIDES, topic) ? GUIDES[topic as MotionGuideTopic] : undefined;
	if (!guide || !motionGuideUsesKit(topic)) {
		return guide;
	}
	return options.kit === false ? `${guide}\n\nThe kit's functions are in the guide you read before (topic kit repeats them).` : `${guide}\n\n${KIT}`;
}
