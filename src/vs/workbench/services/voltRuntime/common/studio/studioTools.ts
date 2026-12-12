/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';
import { isAudioMediaPath, mediaKindOf } from '../tools/mediaInspect.js';
import { STUDIO_OPS } from './studioOps.js';
import { IStudioEffectInfo, STUDIO_EFFECTS, STUDIO_FILE_EXTENSION, STUDIO_KEYFRAME_PROPS, STUDIO_TRANSITIONS, StudioAssetKind } from './studioProject.js';

/**
 * The studio_* tools: how an agent edits a Volt Studio project (a `.voltstudio` file: several
 * clips, music, titles, effects on a timeline). Seven tools, each with a short description, because
 * every chat pays for them: the list of operations and effects is not in the descriptions but
 * behind studio_capabilities, read when an agent starts such work.
 */
export const STUDIO_OPEN_TOOL_NAME = 'studio_open';
export const STUDIO_READ_TOOL_NAME = 'studio_read';
export const STUDIO_CAPABILITIES_TOOL_NAME = 'studio_capabilities';
export const STUDIO_APPLY_TOOL_NAME = 'studio_apply';
export const STUDIO_HISTORY_TOOL_NAME = 'studio_history';
export const STUDIO_RENDER_TOOL_NAME = 'studio_render';
export const STUDIO_ANALYZE_TOOL_NAME = 'studio_analyze';

export const STUDIO_TOOL_NAMES = [STUDIO_OPEN_TOOL_NAME, STUDIO_READ_TOOL_NAME, STUDIO_CAPABILITIES_TOOL_NAME, STUDIO_APPLY_TOOL_NAME, STUDIO_HISTORY_TOOL_NAME, STUDIO_RENDER_TOOL_NAME, STUDIO_ANALYZE_TOOL_NAME] as const;

export function isStudioToolName(name: string): boolean {
	return (STUDIO_TOOL_NAMES as readonly string[]).includes(name);
}

/** The command that shows a project in a Studio tab: `(resource: URI, options?: { chatId?: string; preserveFocus?: boolean })`. */
export const STUDIO_OPEN_COMMAND_ID = 'volt.studio.open';

const PROJECT = { type: 'string', description: 'The .voltstudio file: absolute, or relative to the project folder.' };
const TIME = { type: ['number', 'string'], description: 'Timeline time: seconds, or "0:05", "1:02.5".' };

export const STUDIO_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: STUDIO_OPEN_TOOL_NAME,
		title: 'Opening Studio project',
		group: 'image',
		description: 'Open a Volt Studio project (.voltstudio: a timeline of clips, music, titles and effects) in a tab, or make one from media files (`media`), laid end to end. Returns its path, revision and a summary. For work on several clips; studio_capabilities lists what the editor can do.',
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'The .voltstudio file to open, or where to make it. Default for a new one: beside the first media file.' },
				media: { type: 'array', items: { type: 'string' }, description: 'Video, audio and image files for a new project.' },
				name: { type: 'string', description: 'A new project\'s name.' },
			},
		},
	},
	{
		name: STUDIO_READ_TOOL_NAME,
		title: 'Reading Studio project',
		group: 'image',
		description: 'A Studio project as JSON: frame, assets, tracks (mute, solo, fader, pan) with their clips (ids, times, transforms, effects, keyframes, transitions), the master bus, markers, `view` (the user\'s playhead and selected clips, when a tab shows it), proposals waiting for the user, recent changes. Pass its `revision` back as `base` when you edit.',
		inputSchema: {
			type: 'object',
			properties: { project: PROJECT, from: TIME, to: TIME, history: { type: 'integer', description: 'How many recent changes to list. Default 8.' } },
			required: ['project'],
		},
	},
	{
		name: STUDIO_CAPABILITIES_TOOL_NAME,
		title: 'Reading Studio capabilities',
		group: 'image',
		description: 'Every operation studio_apply takes, with its fields; every picture and sound effect with its ranges; transitions, keyframes, the master bus, and recipes. Read it once before editing a Studio project.',
		inputSchema: { type: 'object', properties: {} },
	},
	{
		name: STUDIO_APPLY_TOOL_NAME,
		title: 'Editing timeline',
		group: 'image',
		description: 'Edit a Studio project: a batch of operations applied together or not at all, recorded in its history under your `note`. `propose: true` leaves them on the timeline for the user to accept or reject (use it when asked for suggestions; apply directly when asked for the edit). Returns the ids made and the new revision, or the exact error or conflict.',
		inputSchema: {
			type: 'object',
			properties: {
				project: PROJECT,
				ops: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] }, description: 'Operations, in order: { type, ...fields } as studio_capabilities lists them.' },
				note: { type: 'string', description: 'Why, in a few words ("Tightened the intro"). The user sees it.' },
				propose: { type: 'boolean' },
				base: { type: 'integer', description: 'The revision you read: the edit is refused if someone else changed the same things since.' },
				working_on: { type: 'string', description: 'What you do next, shown on the clips you touched ("Colour grading").' },
			},
			required: ['project', 'ops', 'note'],
		},
	},
	{
		name: STUDIO_HISTORY_TOOL_NAME,
		title: 'Studio history',
		group: 'image',
		description: 'A Studio project\'s history: `list` it, `undo` your own last change, `revert` one entry, save a `checkpoint`, or `restore` one.',
		inputSchema: {
			type: 'object',
			properties: {
				project: PROJECT,
				action: { type: 'string', enum: ['list', 'undo', 'revert', 'checkpoint', 'restore'] },
				entry: { type: 'string', description: '`revert`: the entry\'s id.' },
				name: { type: 'string', description: '`checkpoint`: its name.' },
				checkpoint: { type: 'string', description: '`restore`: the checkpoint\'s id.' },
			},
			required: ['project', 'action'],
		},
	},
	{
		name: STUDIO_RENDER_TOOL_NAME,
		title: 'Rendering timeline',
		group: 'image',
		description: 'Render a Studio project\'s composed timeline. `frame` (at `at`) and `sheet` (`count` labelled frames over `from`..`to`) return a picture you see: check your edit with them. `preview` (small, `from`..`to`) and `export` (full quality, `<project>.mp4` beside it) return the file\'s path; a long one keeps running, and calling again reports it.',
		inputSchema: {
			type: 'object',
			properties: {
				project: PROJECT,
				kind: { type: 'string', enum: ['frame', 'sheet', 'preview', 'export'] },
				at: TIME, from: TIME, to: TIME,
				count: { type: 'integer', description: '`sheet`: frames, default 6, at most 16.' },
				size: { type: 'integer', description: 'Longest side in pixels (frame 960, sheet cell 512, preview 640).' },
				with_proposals: { type: 'boolean', description: 'Draw waiting proposals as if accepted.' },
			},
			required: ['project', 'kind'],
		},
	},
	{
		name: STUDIO_ANALYZE_TOOL_NAME,
		title: 'Measuring timeline',
		group: 'image',
		description: 'Measure a Studio project\'s mix as it would be exported (or `from`..`to` of it): integrated loudness (LUFS), loudness range, true peak (dBTP), momentary loudness per second, and the silent stretches. `scenes: true` also finds the shot changes of the composed picture; `asset` finds them in one asset\'s file instead. Numbers, as JSON: use them to master the sound, cut silences and cut on shots.',
		inputSchema: {
			type: 'object',
			properties: {
				project: PROJECT,
				from: TIME, to: TIME,
				scenes: { type: 'boolean', description: 'Also find shot changes in the composed picture (slower: it draws every frame, small).' },
				asset: { type: 'string', description: 'An asset id: find the shot changes in its file (times in the file), not the timeline.' },
				silence_db: { type: 'number', description: 'Quieter than this is silence. Default -35.' },
				silence_seconds: { type: 'number', description: 'Shortest silence reported. Default 0.4.' },
			},
			required: ['project'],
		},
	},
];

/** What a media file is on a timeline, by its extension; undefined for one Studio cannot place. */
export function studioAssetKindOf(path: string): StudioAssetKind | undefined {
	if (isAudioMediaPath(path)) {
		return 'audio';
	}
	const kind = mediaKindOf(path);
	return kind === 'video' || kind === 'image' ? kind : undefined;
}

function splitPath(path: string): { readonly folder: string; readonly stem: string } {
	const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
	return { folder: path.slice(0, slash + 1), stem: path.slice(slash + 1).replace(/\.[^.]+$/, '') };
}

/** `clips/intro.mov` -> `clips/intro.voltstudio`, then `intro-2.voltstudio`: where a new project made from media goes. */
export function studioProjectPathFor(media: string, attempt = 1): string {
	const { folder, stem } = splitPath(media);
	return `${folder}${stem || 'project'}${attempt > 1 ? `-${attempt}` : ''}${STUDIO_FILE_EXTENSION}`;
}

/** `ad.voltstudio` -> `ad.mp4`, then `ad-2.mp4`: where studio_render writes an export. */
export function studioExportPath(project: string, attempt = 1): string {
	const { folder, stem } = splitPath(project);
	return `${folder}${stem || 'export'}${attempt > 1 ? `-${attempt}` : ''}.mp4`;
}

/**
 * What an agent is told about working here, after the operations and effects: facts about the
 * tools and this environment, and nothing about what to make or how it should look. The format,
 * the idea, the pacing, the sound and the way of building it are the agent's and the user's to
 * decide; Studio only says what is possible and what is true of the place.
 */
export const STUDIO_NOTES: readonly string[] = [
	'About this environment (facts, not instructions: what to make and how is your call and the user\'s):',
	'- A new project\'s frame is 1080x1920 at 30 fps unless media or set_project says otherwise; a project made from footage takes the footage\'s frame.',
	'- The in-app browser (browser_* tools) can open and capture a live site or app, and read its fonts, colours and copy; in a sandboxed chat, curl and WebFetch to a host may be blocked while the browser is not.',
	'- Skills for building footage and sound may be installed (HyperFrames for motion design in HTML, media tools for music, voice and images): check what this chat has.',
	'- studio_render sheet and frame show you the composed picture; studio_analyze measures the mix as it would export (integrated LUFS, true peak, silences, scene cuts); media_inspect looks at any file, including an export.',
	'- set_master can bring an export to a loudness target with a limiter; exports are stereo 48 kHz. Social platforms normalise to about -14 LUFS.',
	'- Vertical video on TikTok, Reels and Shorts is covered by the apps\' own buttons and captions over roughly the top 220px, the bottom 420px and the right 120px of a 1080x1920 frame; the monitor can show that zone.',
	'- Video the app cannot play itself (ProRes, HEVC) still previews: Studio makes a small copy for the monitor, and exports read the original.',
	'- An export is written beside the project file; a sandboxed chat may not be able to write elsewhere.',
	'- `working_on` in studio_apply and the progress tool show the user what you are doing while you work.',
];

function describeEffect(type: string, info: IStudioEffectInfo): string {
	const params = Object.entries(info.params).map(([name, range]) => `${name} [${range.join(', ')}]${info.units?.[name] ? ` ${info.units[name]}` : ''}`);
	return `- ${type} (${info.label})${info.file ? ', takes `file`: a .cube file' : ''}${params.length ? `: ${params.join(', ')}` : ''}`;
}

/** The effects of one kind, under their groups. */
function describeEffects(kind: IStudioEffectInfo['kind']): string[] {
	const groups = new Map<string, string[]>();
	for (const [type, info] of Object.entries(STUDIO_EFFECTS) as [string, IStudioEffectInfo][]) {
		if (info.kind === kind) {
			groups.set(info.group, [...groups.get(info.group) ?? [], describeEffect(type, info)]);
		}
	}
	return [...groups].flatMap(([group, lines]) => [`${group}:`, ...lines]);
}

/** What studio_capabilities says: every operation and effect, transitions, keys, the master bus and recipes, compactly. */
export function describeStudioCapabilities(): string {
	const lines = [
		'A Studio project is tracks (video, overlay and text tracks stack: a later track draws over an earlier one; audio tracks mix) holding clips. Times are timeline seconds. Every change is a studio_apply batch of the operations below; ids are returned when made, or pass your own `id`.',
		'',
		'Operations (`?` marks an optional field):',
		...Object.entries(STUDIO_OPS).map(([type, info]) => `- ${type}: ${info.summary} { ${Object.entries(info.fields).map(([field, what]) => `${field}: ${what}`).join(', ')} }`),
		'',
		'Effects (add_effect `effect`, with `params` as name [min, max, default] unit). A clip\'s effects apply in order (move_effect reorders, update_effect `off` bypasses one).',
		'Picture effects, for clips on video, overlay and text tracks (a text takes only fadeIn/fadeOut):',
		...describeEffects('video'),
		'Sound effects, for clips on audio tracks and for video clips that carry sound:',
		...describeEffects('audio'),
		'',
		`Transitions (set_transition, \`edge\` in or out, \`transition\` the type): ${Object.entries(STUDIO_TRANSITIONS).map(([type, label]) => `${type} (${label})`).join(', ')}. One plays inside the clip's own first or last \`duration\` seconds, over whatever is under it. A clip that starts where the one before it on the track ends comes in over that clip's held last frame, so a transition in on the later clip is a transition between the two; for a cross dissolve of two moving pictures, put the clips on two tracks and overlap them. fade dips through black: fade out on one clip, fade in on the next. On a sound a transition is a fade of that length. A text slides or fades.`,
		`Keyframes (set_keyframes): ${STUDIO_KEYFRAME_PROPS.join(', ')}. \`keys\` is the whole list for one property, [{ t, value, ease? }] with t in seconds from the clip's start; ease (linear, in, out, inOut, hold; default inOut) says how the value travels from that key to the next, and hold jumps. Between its first and last key the property ignores its fixed value; outside them it holds the nearest key. x and y are fractions of the frame from its centre, scale 1 fits the frame, rotate is degrees, opacity 0 to 1, volume 0 to 2. A text animates x, y and opacity. Splitting or trimming a clip keeps its keys at their moments.`,
		'Mix: each clip has volume and pan (set_clip); each track a fader, pan, mute and solo (update_track; when any track is soloed only soloed tracks sound; tracks with the same `group` are muted, soloed, hidden and locked together); everything ends in the master bus (set_master): volume, `loudness` (the LUFS the export is brought to: -14 for TikTok, Reels and YouTube, -16 for podcasts, null for none) and `limiter` (peaks held at -1 dB). Exports are 48 kHz stereo AAC. studio_analyze measures the result.',
		'',
		'Notes: add_asset fills in duration, size, codec and audio by reading the file when you leave them out. A clip\'s transform x/y is its centre as a fraction of the frame from the middle (0 centre, -0.5 the left or top edge); scale 1 fits the frame. A video clip on a video track also plays its sound; mute a track with update_track. fadeIn/fadeOut fade the picture (or a text); audioFadeIn/audioFadeOut (set_clip) fade the sound. Text: add_clip with `text` on a text track, then set_text and set_transform; texts take fadeIn/fadeOut but no other effect or rotation. Clips with the same `group` (set_clip) are selected together by the user; an operation still moves one clip.',
		'Loop: studio_read -> studio_apply (with `base`) -> studio_render frame or sheet to check the picture, studio_analyze to check the sound -> studio_render export when the user wants the file.',
		'',
		'How operations combine, as examples (starting points, not rules: the numbers are yours to choose):',
		'- Remove silences: studio_analyze gives `silences`; one studio_apply with a remove_range per silence, the last one first (each ripples what follows), leaving 0.1 s of air on each side.',
		'- Clean, loud sound: on each voice clip add_effect highpass { freq: 80 }, then compressor { threshold: -18, ratio: 3 }, then eq (a few dB of `high` for presence, cut `low` if it is boomy), denoise or gate only if there is noise; keep music 12 to 18 dB under the voice (track volume 0.15 to 0.25); set_master { loudness: -14, limiter: true }; studio_analyze: integrated within 1 LU of -14, true peak at or under -1.',
		'- Ken Burns on a photo or a still shot: set_keyframes scale [{ t: 0, value: 1 }, { t: <clip length>, value: 1.15, ease: "linear" }], with x and y keys for a slow drift.',
		'- J cut (sound leads the picture) and L cut (sound trails it): put the clip\'s sound on an audio track as its own clip (add_clip the same asset, same `in`, and set the video clip\'s volume to 0), give both the same `group`, then trim_clip only the picture or only the sound so one starts before or ends after the other.',
		'- Tighten without leaving gaps: ripple_trim moves an edge and pulls or pushes everything after it; roll_edit moves a cut between two clips and nothing else; slip_clip changes which part of the media a clip shows, in place; slide_clip moves a clip between its neighbours, which give or take the room.',
		'- Duck music under a voice: set_keyframes volume on the music clip, down to 0.2 over 0.3 s where the voice starts and back up after it.',
		'- A look: exposure, temperature and tint to balance; tones and curve for contrast; wheels for a cast in shadows or highlights; lut (a .cube file) last, with `intensity` under 1 to soften it; vignette and grain to finish.',
		'',
		...STUDIO_NOTES,
	];
	return lines.join('\n');
}

/** A sound file's facts for add_asset, from `ffprobe -print_format json -show_format -show_streams`. Undefined when it has no sound ffprobe can read. */
export function parseStudioAudioFacts(json: string): { readonly duration?: number; readonly codec?: string; readonly channels?: number; readonly sampleRate?: number; readonly size?: number } | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json.slice(Math.max(0, json.indexOf('{'))));
	} catch {
		return undefined;
	}
	const root = parsed && typeof parsed === 'object' ? parsed as { readonly streams?: unknown; readonly format?: Record<string, unknown> } : undefined;
	const streams = (Array.isArray(root?.streams) ? root.streams : []) as Record<string, unknown>[];
	const audio = streams.find(stream => stream?.codec_type === 'audio');
	if (!root || !audio) {
		return undefined;
	}
	const positive = (value: unknown) => {
		const read = typeof value === 'string' ? Number(value) : value;
		return typeof read === 'number' && Number.isFinite(read) && read > 0 ? read : undefined;
	};
	const duration = positive(root.format?.duration) ?? positive(audio.duration);
	const codec = typeof audio.codec_name === 'string' && audio.codec_name ? audio.codec_name : undefined;
	const channels = positive(audio.channels);
	const sampleRate = positive(audio.sample_rate);
	const size = positive(root.format?.size);
	return { ...(duration ? { duration } : {}), ...(codec ? { codec } : {}), ...(channels ? { channels } : {}), ...(sampleRate ? { sampleRate } : {}), ...(size ? { size } : {}) };
}
