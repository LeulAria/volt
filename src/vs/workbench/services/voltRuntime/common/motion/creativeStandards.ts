/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Creative standards by discipline: what makes an ad, a campaign, an identity, a printed piece, a poster
 * or an explanatory graphic look like a studio made it. Each is read on demand through motion_guide, so a
 * chat pays only for the one it works in. To add a discipline: one entry in CREATIVE_STANDARDS.
 *
 * They are defaults with reasons, never rules: an agent that sees a better way takes it and says why.
 */

const DIRECTION = `# Direction: how creative work is made here

Match the effort to the job. One poster or card: decide the four lines below in your head, make it, look, fix, deliver. A film, a campaign or a deck: write the four lines in your reply, then work in rounds. Only a long piece with separable parts (a campaign in several sizes, a film plus its stills) is worth handing parts to other agents, and each part must be able to stand alone. Never write a planning document nobody asked for.

## Four lines before anything is drawn
1. Who sees it, where, for how long: a feed at thumb speed, a slide across a room, a page in the hand.
2. The one idea, in a sentence without "and".
3. The hook: what stops the eye in the first second or at thumbnail size. A question, a number, a familiar thing made strange, one very large thing, one colour in a quiet field.
4. The system: 3-4 colours (ground, ink, one accent, one deep), one or two typefaces, one light, one finish. Say where it comes from: the brand's own site, a photograph, a film still. Not from habit.

## What the good ones share (from work that people stopped for)
- One subject. Most of the frame is quiet so one part can be loud: a tiny figure in a vast dark field, one red light.
- Values first. Squint: three tones must already make the picture. Colour comes after.
- Scale as contrast: something very large against something very small. Three equal things is a template.
- A restrained palette with one accent, used once per view. Gradients are lit and grainy, never flat computer gradients.
- Type: one family in two weights, or a serif with its italic. Two tones in one headline (the first phrase quiet, the second strong). Tiny mono labels in the corners for facts.
- Real light on real materials with their wear: dust, fingerprints, a scratch, a long shadow from a window.
- Close first, then the whole: start inside a detail, pull back to show what it belongs to. A collection (ten of a kind, numbered) is the payoff.
- A story in four beats: the problem as a question, the thing, the proof, the line and the mark.
- Finish: grain, a soft shadow, a slight blur on what is far. Never glows, sparkles or emoji.

## What gives generated work away
Purple-blue gradients, centred everything, three cards in a row, an icon beside every line, rounded boxes inside rounded boxes, six colours, text that describes the picture, perfect surfaces, everything fading in the same way.

## Rounds
Make it, then look at the real picture (motion_render sheet or image, office look, browser screenshot): never judge from code. Name the three weakest things, fix them, look again. motion_render check measures what eyes miss (type too small for where it is seen, weak contrast, words on a cut, too many colours, filler text): fix what it lists, or keep it and say why, when the design means it. Stop when a round changes nothing a viewer would notice; two or three rounds are normal, five means the idea is wrong.

## Hand over
The right size and format for where it goes, files in posting order, what is invented marked as such, and what you could not judge said plainly (motion and sound are the user's to watch and hear).

Before handing over: topic bar. More by topic: ad, cards, post, brand, brochure, poster, infographic, type, color; film, demo, product, world, game, still, site, deck, document, sheet; kit.`;

const AD = `# An ad

- One line, one picture, one action. If the line needs the picture explained, or the picture needs the line, one of them is wrong.
- The line says what changes for the reader, in their words, with a number when it is true: "Nobody reads the terms. Sidebar does." Two short sentences beat one long one; the second carries the name.
- The picture is the product doing it, the result, or one metaphor. Product: a traced Shot (topic product). Interface: the real screen in phone() or browser(), close enough to read one thing. Idea: a simple line drawing in two inks on a flat field.
- Layout: the subject takes 50-70% and is cut by an edge or overlaps the type; the line is the second thing seen; mark and action are small and in the same place in every size.
- Colour: one flat or softly lit field in the brand's colour, ink, one accent only on the action. Light type on a field needs 4.5:1.
- Sizes from one design, not one design stretched: 1080x1080 and 1080x1350 (feeds), 1080x1920 (stories: keep the top 220 and bottom 420 px clear), 1200x628 and 1600x900 (links, X), 300x250 and 728x90 (display: line and mark only). Re-set the type for each; never scale the whole.
- Words: 3-9 in the line, 2-3 on the action ("See the night", not "Learn more"). No exclamation marks. Under 20% of the picture is words.
- A moving ad: the line in the first second, the product by the second, the mark held for the last 1.5 s, and it must work with the sound off (topic film).
- Judge it at 300 px wide next to other posts: what is it for, in one glance? Then motion_render check with use "feed".`;

const BRAND = `# An identity: mark, type, colour, and how it is shown

- Start from a meaning, then a construction: "one circle, one clean cut". A mark is 1-3 simple shapes on a grid (a square, a circle, one angle). It must read at 16 px and in one colour before any gradient or motion.
- Draw it as SVG paths with real geometry (shared centres, equal gaps, angles from a small set). Show the construction once: grid, circle, angle, measurements in a small table.
- Wordmark: one typeface, tracking set by eye, optical size matched to the mark's weight. Width of the lockup gap = one stroke of the mark.
- Colour: one brand colour with a deep and a pale of the same hue, ink, paper. Name them and give hex. Test the pair for 4.5:1.
- The presentation is the work: 6-9 boards in one system (topic deck or one wide picture cut with slices). Board order: the idea in a line, the lockup alone on paper, the parts, the construction, the mark in motion (frames in a row), the mark large and cropped by the frame, in use (a card, an app icon, a sign, a screen).
- Headlines in two tones: the first phrase in the pale colour, the second in ink.
- Atmosphere without clutter: a soft, grainy light of the brand colour behind the mark (Surface glow with grain), blur for depth. No mockup filled with stock objects.
- A system is shown as a bento: one board of unequal rounded cells in the brand colour and black, each holding one part (the typeface as ABC and a full alphabet, the mark alone, the colour chips, six to twelve icons in one style, a pattern made from the mark, a line of copy in the brand's voice, the mark on a real thing). In a film each cell opens to fill the frame in turn.
- A mark with a character (a pointer with a face, a remote with an eye) carries a campaign: draw six expressions of it on one grid, and a pattern of it repeated with one in another colour.
- Motion: the mark assembles the way it is constructed (the cut is made, the parts settle), 0.6-1.2 s, then stops. Nothing spins or bounces.
- Judge it: small, in black, upside down (shape still holds), and beside three real marks of the field.`;

const BROCHURE = `# A brochure, flyer, one-pager or leaflet (print and PDF)

- It is read in the hand, in order: cover, the promise opened up, proof, how to act. Write the page list first, one job per page.
- Make it as ONE wide picture, pages side by side, and cut it: template "brochure"; motion_render image with slices: pages and out ending .pdf gives a real PDF, one page per slice, at print size. A4 is 1240x1754 px per page (use scale 2 for 300 dpi), Letter 1275x1650, DL 585x1240, a square 1240x1240. A tri-fold is 3 panels outside and 3 inside: two wide pictures.
- A grid and stay on it: 12 columns, margins 70-90 px on A4 at 1240 wide (15-18 mm), one baseline step (8 px). Everything starts on 2 or 3 left edges, no more.
- Type for paper: text 9.5-11 pt (26-31 px at 1240 wide), line height 1.4, 50-70 characters a line; headings 2.2-3 times the text; one display size for the cover, 5-8 times the text. Nothing under 7 pt (20 px).
- Cover: one picture or one very large word, the name, one line. No list of features.
- Inside: every spread has one large thing (a picture, a number, a quote) and a calm column of text. Alternate: picture left, then right. A page of only text gets a pull quote or a figure.
- Pictures made for it in one light (product: Shot; places and abstract: Surface; explanation: Engraving or a diagram), bleeding off at least one edge. Captions in small mono or italics.
- Facts: prices with currency and date, a real address line, how to reach them, a QR only if there is a real link. Invented details are marked in your answer.
- Print: keep words 40 px from every edge and fold; black text is one ink (#111 on screen is fine); pictures at scale 2.
- Judge every page at full size and the whole run small: do the pages look like one family, and does each still have one thing that leads?`;

const POSTER = `# A poster, artwork, cover or wallpaper

- It is one picture with one feeling. Write the feeling and the single subject before anything else: "a monk before a red sun: quiet, enormous".
- Composition carries it. Pick one: a tiny subject in a vast field (the subject under 8% of the frame, on a third or dead centre); one form filling the frame and cut by it; a path (stairs, a spiral, a shore) that leads to the subject; a frame inside the frame (an arch, a window).
- Value plan in three tones, 70 / 25 / 5: a large dark or light field, a middle mass, and a small bright accent where the eye must land. The accent is the only saturated colour.
- Light makes the mood: one source, low and from behind or the side; haze so far things fade; shadows with a colour (blue under warm light).
- Build it in 3D when it has depth (World for land, sea, sky and scattered growth; Studio or a traced Shot for objects and figures as simple, well-lit forms), in a Surface when it is abstract (glow, silk, flow, folds: blurred light with grain), in layers of flat shape when it is graphic.
- Abstract fields: 2-3 hues from one side of the wheel plus one opposite spark, a clear bright core, a dark resting area, grain 0.04-0.07.
- Finish in the stage: grain, a little vignette, a touch of aberration at the edges for film character. Never sharpen, never add lens flares.
- Type, if any: small, one line, at the foot or along an edge, in a face that fits the feeling (Instrument Serif italic, a wide grotesque, mono). A title set large must be part of the picture: behind the subject, cut by it.
- Sizes: 1638x2048 (4:5), 2160x3840 (phone wallpaper), 3840x2160 (desktop), 1410x2000 (print poster, scale 2-3).
- A series: one rule held (same horizon, same figure, same accent), one thing changed. Number them.
- Judge it at 15% size and in grey: does the shape still read, and is there one place the eye goes?`;

const INFOGRAPHIC = `# An infographic, diagram or explanatory visual

- It answers one question. Write the question and the answer as the title ("Round corners cut 17.6 px. Squircles cut 9.5").
- Accuracy first: every length, angle, area and position comes from the numbers, computed in code. Never draw a bar or a curve by eye. Units on everything; the source at the foot.
- One encoding per meaning: colour means one thing all the way through (blue = ours, amber = theirs), and the label wears the colour of what it names. Two or three such colours on a quiet dark or paper ground.
- Label on the thing, not in a legend: a small pill beside the curve, a leader line when it must sit apart. Numbers in tabular figures.
- Show the thing and its cause side by side: the picture and the code or formula that makes it, changing together. One step at a time; what changed is highlighted, the rest dims.
- Order for the eye: title, the main figure (largest), then 2-4 supporting facts, each with a number. Left to right or top to bottom, one direction.
- Charts: start bars at zero, one highlighted series, direct labels, no gridlines beyond a faint few, no 3D, no pie over 4 parts.
- A sequence that explains (a film or carousel): build it in the order someone would reason, hold each step 1.5-2.5 s, and end on the full picture.
- Technical drawings: construction lines thin and dashed, measured parts solid, points as small squares, a small table of the measurements beside it.
- Judge it: cover the title; can someone say the point from the picture alone? Then check every number against its source.`;

const TYPE = `# Type

- One family in two weights does most jobs. A second face only for a reason: a serif italic for one feeling word, a mono for facts and labels.
- In the kit: Inter (text and UI), Inter Tight (headlines), Archivo (font-stretch 62-125%: condensed posters, wide marks), Bricolage Grotesque (friendly display), Anton (loud, short words), Instrument Serif (editorial, with a real italic), Geist Mono (labels, numbers, code).
- A scale, not sizes: pick a ratio and keep to 3-4 steps. Display : text is 5-10 to 1 on posters and ads, 2.5-4 to 1 in documents. Two sizes that are nearly the same are a mistake.
- Large type: tracking -0.03 to -0.06 em, line height 0.9-1.05, weight 500-650. Small type: tracking 0 to +0.01, line height 1.4-1.5. Caps and mono labels: tracking +0.06 to +0.12, 11-13 px, 60% ink.
- Lines break by sense: never a lone word on the last line, never "a" or "the" at a line end in a headline. 2-5 words a line in display.
- Emphasis one way at a time: weight, or colour, or italic. Two-tone headlines: the quiet half at 45-55% ink.
- Measure 50-75 characters for text; left-aligned, ragged right. Centre only short display lines.
- Numbers: tabular figures in tables and counters, the unit smaller and lighter, a real minus and multiplication sign.
- Hanging and optical: align text to the stem of the first letter, pull quotes' marks into the margin, set punctuation after large type smaller.
- Least sizes where it is seen: feed 20 px on 1080; slide 2.2% of the height; print 7 pt; interface 13 px.`;

const COLOR = `# Colour

- Four roles: ground (60-70% of the area), ink, one accent (under 10%, the thing to notice), one deep or pale partner of the accent. A second accent needs a second meaning.
- Take palettes from light, not from a picker: a photograph or film still of the mood gives the lightest, the key colour, a second, and the deepest (warm street light on wet green; coastal apricot into violet; tungsten red beside emerald shadow). Sample those four and stay inside them.
- Never pure black or white as a ground: tint both toward the accent (#0d0e12, #f4f2ee).
- Neighbours on the wheel make calm (blue, indigo, violet); one opposite spark makes life (orange on deep blue). Equal amounts of opposites fight.
- Saturation is a budget: one saturated colour looks rich among greys and loud among other saturated ones.
- Gradients that look lit: 2-3 stops close in hue, a bright core off-centre, falloff to a deep version of the same hue, and grain (0.04-0.07) so they do not band. A thin warm edge where two fields meet reads as light.
- Depth by temperature: warm comes forward, cool goes back; shadows carry the opposite tint of the light.
- Meaning stays fixed: if blue is "ours" in one place it is ours everywhere. Red and green carry good and bad whether you want it or not.
- Contrast: text 4.5:1, large type and marks 3:1, checked where the ground is lightest behind them.
- Dark designs: raise surfaces by lightness (6%, 10%, 14%), not by shadow; keep the accent the only chroma.`;

const BAR = `# The bar: what is accepted

The measure is work a studio would publish under its own name: a launch film from a product team with a motion designer, a deck from a design agency, a post that designers save. Not "good for generated". Hold the finished piece to this before you hand it over. What fails is redone, not explained.

## Five questions, answered by looking at the real picture
1. At thumbnail size, or in the first second, is it clear what this is and why to look? If you must read to know, it fails.
2. Is there ONE thing that leads, three to eight times larger or brighter than the rest? Equal things fail.
3. Would every element be missed if removed? Take out what would not: the second accent, the extra card, the icon beside the line, the sentence that says what the picture shows.
4. Is everything in it real? Names, amounts, dates and screens that belong together and add up; objects built from photographs of the real thing; nothing that reads as filler.
5. Does it have a finish? Light with a direction, shadow where things touch, grain so gradients do not band, blur on what is far or fast, type on a scale with optical spacing.

## What the best of this year's work has in common (studied, not assumed)
- Restraint. One brand colour, a neutral ground, ink. Monlo's film is cream, one red and one gold coin; Corpus is grey, one blue; the flight search is one blue and white for 8 seconds. Count your colours: more than three with meaning fails.
- A phrase at a time, two or three words, very large, with one word in the accent ("Save it.", "Grow it.", "Send it."). The phrase and the picture make the same point at the same moment.
- Real interface, close. One control fills the frame, a pointer acts on it, the result follows. A whole dashboard shrunk into a card says nothing.
- Depth made, not faked: objects in 3D with soft focus beyond them, motion blur on every move, a device that turns in real light.
- A system, not pieces: the same corner radius, the same three sizes of type, the same grid, the same light in every frame, slide and card. A brand film shows the system as a bento of its parts (mark, type, colour, icons, pattern, in use).
- Things become the next thing: the dot becomes the button, the bar becomes the panel, the line becomes the chart. Cuts are for scene changes.
- An ending that holds: mark, one line, 1.5 to 2 seconds of stillness.

## Redone on sight
Centred title over a purple-blue gradient. Three equal cards in a row. Bullet lists on a slide. A flat #000 or #fff ground. Emoji as icons. A glow behind everything. Type under 2% of a slide's height. A product that is a smooth ball with a painted highlight. Stock-looking filler pictures. Everything fading up the same way. A first frame that is black or empty. Sound made of beeps.

## Rounds are not optional
Anything handed over has been looked at as a picture at least twice: once whole (sheet), once at the size it is seen (300 px for a feed, a slide across a room). Each round names the three weakest things and fixes them. motion_render check must come back clean, or each thing left is named with the reason the design means it. Say in your answer what you changed between rounds in one line; that is the proof it was looked at.

## Say what you cannot reach
Hand-drawn character animation, photographed people and places, and footage-style shots come from cameras and video models, not from code. Say so, and offer what code does well instead: type, interface, product, data, abstract light, built 3D worlds.`;

const POST = `# Graphic art for a post (X, LinkedIn, Dribbble): one picture people stop for

- One idea, one object. A single component, card, chart or line of type on a ground of drawn light. The ones that travel are a dropdown on a red sweep, a status card on white, a search field where the letters line up.
- Size: 2160x2700 (4:5) shows largest in a feed; 2400x1350 (16:9) for one wide picture; a set of 2 or 4 fills the grid. Template "post".
- The object is real interface, at its true size, enlarged whole (scale 3 to 4): 1 px hairlines, radius outside = radius inside + padding, rows of 34 to 40 px at 14 to 15 px type, one row selected, a shortcut or a count at the right, icons from one set with one stroke. Believable content: branch names, file kinds, places, people. It takes 45 to 65% of the width.
- The ground carries the colour, the object stays neutral (white or near black). Surface looks made for this: rays (light shafts), mesh (a lit gradient), hills, window (sun through panes), folds, fluted, silk, halftone. Two or three hues from one side of the wheel, a bright part and a dark rest, grain. The bright part sits away from the edge of the object that must be read.
- Shadow: wide and soft under the object (y 40 to 60, blur 90 to 120, 25 to 35%), plus a hairline. On a light ground the shadow takes the ground's hue.
- A set is one rule held and one thing changed: the same object size and place, a different ground and palette per picture; or the same ground and nine variations of the object. Never nine different ideas.
- Type-only posts: one typeface, one colour field, one interaction shown in frames (what lines up, what moves). The idea is the design.
- No caption inside the picture unless it is the object. No logo larger than 3% of the width.
- Judge at 300 px wide beside other posts: the object reads, the ground does not fight it, and the edge of the object is crisp. Then motion_render check with use "feed".`;

export const CREATIVE_STANDARDS = {
	direction: DIRECTION,
	bar: BAR,
	ad: AD,
	brand: BRAND,
	post: POST,
	brochure: BROCHURE,
	poster: POSTER,
	infographic: INFOGRAPHIC,
	type: TYPE,
	color: COLOR,
} as const;

export type CreativeStandardTopic = keyof typeof CREATIVE_STANDARDS;
export const CREATIVE_STANDARD_TOPICS = Object.keys(CREATIVE_STANDARDS) as CreativeStandardTopic[];

/** Standards whose work is drawn with the kit: its functions come with them. */
export const CREATIVE_STANDARDS_WITH_KIT: readonly CreativeStandardTopic[] = ['ad', 'brand', 'post', 'brochure', 'poster', 'infographic'];
