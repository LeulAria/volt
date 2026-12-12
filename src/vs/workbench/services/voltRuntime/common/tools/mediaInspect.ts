/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IVoltHostToolInfo } from '../hostTools.js';

/**
 * media_inspect: an agent's eyes on a video, a PDF or an image. It built a reel, exported a PDF or
 * was handed a clip, and without this it either guessed what is in it or wrote ffmpeg scripts to
 * find out. One call returns the asset's facts (length, size, codec, pages) and a contact sheet of
 * frames or pages, each labelled with its time or page, and saves every frame as a file the agent
 * can read or pass on. Pure rules here (arguments, timestamps, spacing, probe output, the shell
 * script); the window's service runs the script and reads the pictures back.
 */
export const MEDIA_INSPECT_TOOL_NAME = 'media_inspect';

export const MEDIA_INSPECT_TOOL_NAMES = [MEDIA_INSPECT_TOOL_NAME] as const;

/** Frames or pages of one call. */
export const DEFAULT_MEDIA_COUNT = 6;
export const MAX_MEDIA_COUNT = 16;
/** The longest side of a saved frame, in pixels. */
export const DEFAULT_MEDIA_WIDTH = 512;
export const MIN_MEDIA_WIDTH = 64;
export const MAX_MEDIA_WIDTH = 2048;
/** The contact sheet is at most this wide: a model scales a larger picture down anyway. */
export const MAX_SHEET_WIDTH = 2048;
/** Where Homebrew and manual installs put ffmpeg and poppler, when the app's PATH lacks them. */
export const MEDIA_EXTRA_PATH = '/opt/homebrew/bin:/usr/local/bin';

export const MEDIA_INSPECT_TOOLS: readonly IVoltHostToolInfo[] = [
	{
		name: MEDIA_INSPECT_TOOL_NAME,
		title: 'Inspecting media',
		group: 'image',
		description: [
			'Look into a video, a PDF or an image file: its facts (video: duration, resolution, fps, codec, audio, size; PDF: pages and page size; image: dimensions) and what it shows.',
			'Returns one contact sheet picture of frames (video) or pages (PDF), each labelled with its timestamp or page number, and saves every frame as a JPEG whose path is listed, so you can read one at full size or pass it on.',
			'Without `at` you get `count` frames spread evenly over the video (or over `from`..`to`), or `count` pages spread over the PDF. With `at` you get exactly those timestamps or pages.',
			'Use it to check a video or PDF you rendered or edited before saying it is done, and to see a clip or document the user gave you. Do not write ffmpeg, ffprobe or pdftoppm scripts for this.',
			'The file itself never goes to you: only the frames and facts you ask for. Start with one overview of the whole file, then ask for the range you need with `from`/`to`; a repeated call is answered from a cache, and each result lists what this chat has already seen.',
			'`audio: true` adds, as text, where the sound is silent and how loud each part is (to cut dead air without listening); `scenes: true` adds the shot changes and, without `at`, shows the first frame of each shot.',
		].join(' '),
		inputSchema: {
			type: 'object',
			properties: {
				path: { type: 'string', description: 'The video (mp4, mov, webm, m4v, mkv, avi, gif), PDF or image file (or, with `audio`, an audio file): absolute, or relative to the project.' },
				at: { type: 'array', items: { type: ['string', 'number'] }, description: 'Video: timestamps to grab, e.g. ["0:05", "12.5s", "1:02:03"] (a bare number is seconds). PDF: page numbers, e.g. [1, 4, 9]. At most 16.' },
				count: { type: 'integer', description: 'Without `at`: how many frames or pages, spread evenly. Default 6, at most 16.' },
				from: { type: 'string', description: 'Video: start of the part to look at ("0:05", "12.5s"). PDF: first page. Default: the start.' },
				to: { type: 'string', description: 'Video: end of the part to look at. PDF: last page. Default: the end.' },
				width: { type: 'integer', description: 'Longest side of each saved frame in pixels. Default 512, at most 2048. Raise it to read small text.' },
				audio: { type: 'boolean', description: 'Video or audio file: also report silent stretches and loudness over the range, as text.' },
				scenes: { type: 'boolean', description: 'Video: also report shot changes in the range; without `at`, the frames are the first of each shot.' },
			},
			required: ['path'],
		},
	},
];

export function isMediaInspectToolName(name: string): boolean {
	return (MEDIA_INSPECT_TOOL_NAMES as readonly string[]).includes(name);
}

export type MediaKind = 'video' | 'pdf' | 'image';

const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'aif', 'aiff', 'wma', 'caf']);

/** A sound file, by its extension. */
export function isAudioMediaPath(path: string): boolean {
	const ext = /\.([a-z0-9]+)$/i.exec(path.trim())?.[1].toLowerCase();
	return !!ext && AUDIO_EXTENSIONS.has(ext);
}

const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'm4v', 'mkv', 'avi', 'gif', 'mpg', 'mpeg', 'ts', 'flv', 'wmv', '3gp', 'ogv']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif']);

/** What a file is, by its extension; undefined for one media_inspect does not read. */
export function mediaKindOf(path: string): MediaKind | undefined {
	const match = /\.([a-z0-9]+)$/i.exec(path.trim());
	const ext = match?.[1].toLowerCase();
	if (!ext) {
		return undefined;
	}
	return ext === 'pdf' ? 'pdf' : VIDEO_EXTENSIONS.has(ext) ? 'video' : IMAGE_EXTENSIONS.has(ext) ? 'image' : undefined;
}

//#region Timestamps

/**
 * "0:05", "1:02:03.5", "12.5s", "1m30s", "90", "2 min" and numbers (seconds) -> seconds. Undefined
 * when it is not a time.
 */
export function parseMediaTimestamp(value: unknown): number | undefined {
	if (typeof value === 'number') {
		return Number.isFinite(value) && value >= 0 ? value : undefined;
	}
	if (typeof value !== 'string') {
		return undefined;
	}
	const source = value.trim().toLowerCase();
	if (!source) {
		return undefined;
	}
	const clock = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(source);
	if (clock) {
		return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
	}
	const part = /(\d+(?:\.\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)?\s*/y;
	let total = 0;
	let at = 0;
	while (at < source.length) {
		part.lastIndex = at;
		const match = part.exec(source);
		if (!match) {
			return undefined;
		}
		const unit = match[2] ?? 's';
		const factor = unit.startsWith('ms') || unit.startsWith('mil') ? 0.001 : unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1;
		total += Number(match[1]) * factor;
		at = part.lastIndex;
	}
	return total;
}

/** "0:05.0", "12:34.5", "1:02:03.5": a time in a video, to the tenth. */
export function formatMediaTimestamp(seconds: number): string {
	const tenths = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 10));
	const whole = Math.floor(tenths / 10);
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = String(whole % 60).padStart(2, '0');
	return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${s}.${tenths % 10}`;
}

/**
 * `count` times spread over `from`..`to`: the middle of each of `count` equal parts, so the first
 * is not the black frame a video opens on and the last is not past its end.
 */
export function evenTimestamps(count: number, from: number, to: number): number[] {
	const n = Math.max(1, Math.floor(count));
	const span = Math.max(0, to - from);
	return Array.from({ length: n }, (_, index) => Math.round((from + span * (index + 0.5) / n) * 1000) / 1000);
}

/** `count` pages spread over `first`..`last`, both ends included, none twice. */
export function evenPages(count: number, first: number, last: number): number[] {
	const total = Math.max(0, last - first + 1);
	const n = Math.min(Math.max(1, Math.floor(count)), total);
	if (n <= 1) {
		return total ? [first] : [];
	}
	const pages = Array.from({ length: n }, (_, index) => first + Math.round(index * (total - 1) / (n - 1)));
	return [...new Set(pages)];
}

//#endregion

//#region Arguments

export interface IMediaInspectArgs {
	readonly path: string;
	/** Timestamps or pages as the agent wrote them; undefined: spread `count` evenly. */
	readonly at: readonly unknown[] | undefined;
	readonly count: number;
	readonly from: unknown;
	readonly to: unknown;
	readonly width: number;
	/** Also say where the sound is silent and how loud it is. */
	readonly audio?: boolean;
	/** Also find the shot changes. */
	readonly scenes?: boolean;
}

function wholeNumber(value: unknown): number | undefined {
	const number = typeof value === 'string' && value.trim() ? Number(value.trim()) : value;
	return typeof number === 'number' && Number.isFinite(number) ? Math.round(number) : undefined;
}

export function parseMediaInspectArgs(args: Readonly<Record<string, unknown>>): IMediaInspectArgs | { readonly error: string } {
	const raw = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : typeof args.file === 'string' ? args.file.trim() : '';
	if (!raw) {
		return { error: 'Pass `path`: the video, PDF or image file to look into.' };
	}
	const at = Array.isArray(args.at) ? args.at : args.at !== undefined && args.at !== null && args.at !== '' ? [args.at] : undefined;
	if (at && at.length > MAX_MEDIA_COUNT) {
		return { error: `\`at\` takes at most ${MAX_MEDIA_COUNT} entries per call; call again for the rest.` };
	}
	const count = wholeNumber(args.count);
	if (args.count !== undefined && args.count !== null && (count === undefined || count < 1)) {
		return { error: '`count` must be a whole number of 1 or more.' };
	}
	const width = wholeNumber(args.width);
	if (args.width !== undefined && args.width !== null && (width === undefined || width < 1)) {
		return { error: '`width` must be a number of pixels.' };
	}
	return {
		path: raw,
		at: at?.length ? at : undefined,
		count: Math.min(count ?? DEFAULT_MEDIA_COUNT, MAX_MEDIA_COUNT),
		from: args.from ?? undefined,
		to: args.to ?? undefined,
		width: Math.min(Math.max(width ?? DEFAULT_MEDIA_WIDTH, MIN_MEDIA_WIDTH), MAX_MEDIA_WIDTH),
		...(args.audio === true || args.audio === 'true' ? { audio: true } : {}),
		...(args.scenes === true || args.scenes === 'true' ? { scenes: true } : {}),
	};
}

/** The times to grab from a video `duration` seconds long (0: unknown), in order. */
export function planVideoFrames(args: Pick<IMediaInspectArgs, 'at' | 'count' | 'from' | 'to'>, duration: number): { readonly times: readonly number[]; readonly notes: readonly string[] } | { readonly error: string } {
	const notes: string[] = [];
	// The last frame starts one frame before the end: a seek to the end itself decodes nothing.
	const last = duration > 0 ? Math.max(0, duration - 0.05) : Number.MAX_SAFE_INTEGER;
	if (args.at) {
		const times: number[] = [];
		for (const entry of args.at) {
			const time = parseMediaTimestamp(entry);
			if (time === undefined) {
				return { error: `\`at\` entry ${JSON.stringify(entry)} is not a time. Write it like "0:05", "12.5s" or "1:02:03".` };
			}
			if (time > last && duration > 0 && time > duration) {
				notes.push(`${formatMediaTimestamp(time)} is past the end (${formatMediaTimestamp(duration)}); took the last frame instead.`);
			}
			times.push(Math.round(Math.min(time, last) * 1000) / 1000);
		}
		return { times, notes };
	}
	const from = args.from === undefined ? 0 : parseMediaTimestamp(args.from);
	const to = args.to === undefined ? duration : parseMediaTimestamp(args.to);
	if (from === undefined || to === undefined) {
		return { error: '`from` and `to` are times in the video, like "0:05" or "12.5s".' };
	}
	if (duration <= 0) {
		if (args.to === undefined) {
			// A file whose length ffprobe cannot tell: its first frame is all there is to spread over.
			return { times: [from], notes: ['The file does not say how long it is; took one frame. Pass `at` or `to` to pick others.'] };
		}
		return to > from ? { times: evenTimestamps(args.count, from, to), notes } : { error: '`to` must be after `from`.' };
	}
	const start = Math.min(from, last);
	const end = Math.min(to, duration);
	if (end <= start) {
		return { error: `\`from\` (${formatMediaTimestamp(from)}) must be before \`to\` (${formatMediaTimestamp(to)}) and inside the video (${formatMediaTimestamp(duration)} long).` };
	}
	return { times: evenTimestamps(args.count, start, end).map(time => Math.min(time, last)), notes };
}

/** The pages to draw from a PDF of `pages` pages, in order. */
export function planPdfPages(args: Pick<IMediaInspectArgs, 'at' | 'count' | 'from' | 'to'>, pages: number): { readonly pages: readonly number[]; readonly notes: readonly string[] } | { readonly error: string } {
	const notes: string[] = [];
	const page = (value: unknown): number | undefined => {
		const number = wholeNumber(typeof value === 'string' ? value.replace(/^\s*(?:page|p)\.?\s*/i, '') : value);
		return number !== undefined && number >= 1 ? number : undefined;
	};
	if (args.at) {
		const picked: number[] = [];
		for (const entry of args.at) {
			const number = page(entry);
			if (number === undefined) {
				return { error: `\`at\` entry ${JSON.stringify(entry)} is not a page number. For a PDF, pass pages like [1, 4, 9].` };
			}
			if (number > pages) {
				notes.push(`Page ${number} does not exist (the PDF has ${pages}).`);
			} else if (!picked.includes(number)) {
				picked.push(number);
			}
		}
		return picked.length ? { pages: picked, notes } : { error: `None of those pages exist: the PDF has ${pages} page${pages === 1 ? '' : 's'}.` };
	}
	const first = args.from === undefined ? 1 : page(args.from);
	const last = args.to === undefined ? pages : page(args.to);
	if (first === undefined || last === undefined) {
		return { error: 'For a PDF, `from` and `to` are page numbers.' };
	}
	const end = Math.min(last, pages);
	if (first > end) {
		return { error: `\`from\` (page ${first}) must not be after \`to\` (page ${end}); the PDF has ${pages} page${pages === 1 ? '' : 's'}.` };
	}
	return { pages: evenPages(args.count, first, end), notes };
}

//#endregion

//#region What the probes print

export interface IVideoFacts {
	/** Seconds; 0 when the file does not say. */
	readonly duration: number;
	readonly width: number;
	readonly height: number;
	readonly fps: number | undefined;
	readonly codec: string | undefined;
	readonly pixelFormat: string | undefined;
	/** Degrees the player turns the picture by (a phone's portrait clip): the size above is already turned. */
	readonly rotation: number;
	readonly frames: number | undefined;
	readonly audio: { readonly codec: string | undefined; readonly channels: number | undefined; readonly sampleRate: number | undefined } | undefined;
	readonly container: string | undefined;
	readonly sizeBytes: number | undefined;
	readonly bitRate: number | undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function numeric(value: unknown): number | undefined {
	const number = typeof value === 'string' ? Number(value) : value;
	return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function label(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** "30000/1001" -> 29.97. */
export function parseFrameRate(value: unknown): number | undefined {
	if (typeof value !== 'string') {
		return numeric(value);
	}
	const [top, bottom] = value.split('/').map(Number);
	const rate = bottom === undefined ? top : bottom ? top / bottom : NaN;
	return Number.isFinite(rate) && rate > 0 ? Math.round(rate * 1000) / 1000 : undefined;
}

/** `ffprobe -print_format json -show_format -show_streams`, read. Undefined when it has no picture. */
export function parseFfprobe(json: string): IVideoFacts | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json.slice(Math.max(0, json.indexOf('{'))));
	} catch {
		return undefined;
	}
	const root = record(parsed);
	const streams = (Array.isArray(root?.streams) ? root.streams : []).map(record).filter((stream): stream is Record<string, unknown> => !!stream);
	// A cover image in an audio file is a "video" stream too: the real one comes first.
	const video = streams.find(stream => stream.codec_type === 'video' && record(stream.disposition)?.attached_pic !== 1) ?? streams.find(stream => stream.codec_type === 'video');
	if (!video) {
		return undefined;
	}
	const audio = streams.find(stream => stream.codec_type === 'audio');
	const format = record(root?.format);
	const sideData = (Array.isArray(video.side_data_list) ? video.side_data_list : []).map(record);
	const turned = numeric(sideData.find(side => numeric(side?.rotation) !== undefined)?.rotation) ?? numeric(record(video.tags)?.rotate) ?? 0;
	const rotation = ((Math.round(turned) % 360) + 360) % 360;
	const sideways = rotation === 90 || rotation === 270;
	const width = numeric(video.width) ?? 0;
	const height = numeric(video.height) ?? 0;
	return {
		duration: Math.max(0, numeric(format?.duration) ?? numeric(video.duration) ?? 0),
		width: sideways ? height : width,
		height: sideways ? width : height,
		fps: parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate),
		codec: label(video.codec_name),
		pixelFormat: label(video.pix_fmt),
		rotation,
		frames: numeric(video.nb_frames),
		audio: audio ? { codec: label(audio.codec_name), channels: numeric(audio.channels), sampleRate: numeric(audio.sample_rate) } : undefined,
		container: label(format?.format_long_name) ?? label(format?.format_name),
		sizeBytes: numeric(format?.size),
		bitRate: numeric(format?.bit_rate),
	};
}

/** A sound file's (or a video's sound's) facts from the same ffprobe output. Undefined when it cannot be read. */
export function parseFfprobeAudio(json: string): { readonly duration: number; readonly hasAudio: boolean } | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json.slice(Math.max(0, json.indexOf('{'))));
	} catch {
		return undefined;
	}
	const root = record(parsed);
	const streams = (Array.isArray(root?.streams) ? root.streams : []).map(record);
	const audio = streams.find(stream => stream?.codec_type === 'audio');
	const duration = numeric(record(root?.format)?.duration) ?? numeric(audio?.duration);
	return root && (audio || duration !== undefined) ? { duration: Math.max(0, duration ?? 0), hasAudio: !!audio } : undefined;
}

export interface IPdfFacts {
	readonly pages: number;
	/** "612 x 792 pts (letter)", as pdfinfo says it. */
	readonly pageSize: string | undefined;
	/** Width over height of the first page. */
	readonly aspect: number | undefined;
	readonly title: string | undefined;
	readonly producer: string | undefined;
	readonly encrypted: boolean;
}

/** `pdfinfo`'s "Key: value" lines, read. Undefined without a page count. */
export function parsePdfInfo(text: string): IPdfFacts | undefined {
	const fields = new Map<string, string>();
	for (const line of text.replace(/\r/g, '').split('\n')) {
		const match = /^([A-Za-z][A-Za-z ]*?):\s*(.*)$/.exec(line);
		if (match && !fields.has(match[1].toLowerCase())) {
			fields.set(match[1].toLowerCase(), match[2].trim());
		}
	}
	const pages = Number(fields.get('pages'));
	if (!Number.isInteger(pages) || pages < 1) {
		return undefined;
	}
	const pageSize = fields.get('page size') || undefined;
	const size = pageSize ? /([\d.]+)\s*x\s*([\d.]+)/.exec(pageSize) : null;
	const turned = Number(fields.get('page rot')) % 180 !== 0;
	const ratio = size && Number(size[2]) > 0 ? Number(size[1]) / Number(size[2]) : undefined;
	return {
		pages,
		pageSize,
		aspect: ratio ? (turned ? 1 / ratio : ratio) : undefined,
		title: fields.get('title') || undefined,
		producer: fields.get('producer') || fields.get('creator') || undefined,
		encrypted: /^yes/i.test(fields.get('encrypted') ?? ''),
	};
}

/** "1.4 MB", "820 KB", "512 bytes". */
export function formatMediaSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} bytes`;
	}
	const units = ['KB', 'MB', 'GB', 'TB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`;
}

/** A video's facts in one line for the agent. */
export function describeVideoFacts(facts: IVideoFacts): string {
	const parts: string[] = [];
	parts.push(facts.duration > 0 ? `${formatMediaTimestamp(facts.duration)} long (${Math.round(facts.duration * 100) / 100} s)` : 'length unknown');
	if (facts.width && facts.height) {
		parts.push(`${facts.width}x${facts.height}${facts.rotation ? ` (stored turned ${facts.rotation} degrees)` : ''}`);
	}
	if (facts.fps) {
		parts.push(`${facts.fps} fps${facts.frames ? ` (${facts.frames} frames)` : ''}`);
	}
	if (facts.codec) {
		parts.push(`${facts.codec}${facts.pixelFormat ? ` ${facts.pixelFormat}` : ''}`);
	}
	parts.push(facts.audio
		? `audio ${[facts.audio.codec, facts.audio.channels === 1 ? 'mono' : facts.audio.channels === 2 ? 'stereo' : facts.audio.channels ? `${facts.audio.channels} channels` : undefined, facts.audio.sampleRate ? `${facts.audio.sampleRate} Hz` : undefined].filter(Boolean).join(' ')}`.trim()
		: 'no audio');
	if (facts.sizeBytes !== undefined) {
		parts.push(formatMediaSize(facts.sizeBytes));
	}
	if (facts.bitRate) {
		parts.push(`${Math.round(facts.bitRate / 1000)} kb/s`);
	}
	if (facts.container) {
		parts.push(facts.container);
	}
	return parts.join(', ');
}

export function describePdfFacts(facts: IPdfFacts, sizeBytes?: number): string {
	return [
		`${facts.pages} page${facts.pages === 1 ? '' : 's'}`,
		facts.pageSize ? `page size ${facts.pageSize}` : undefined,
		facts.title ? `title "${facts.title}"` : undefined,
		facts.producer ? `made with ${facts.producer}` : undefined,
		facts.encrypted ? 'encrypted' : undefined,
		sizeBytes !== undefined ? formatMediaSize(sizeBytes) : undefined,
	].filter(Boolean).join(', ');
}

//#endregion

//#region The shell scripts

/** A value as one word of a POSIX shell command line. */
export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Columns and rows of a contact sheet of `count` pictures, wider than tall. */
export function sheetGrid(count: number): { readonly columns: number; readonly rows: number } {
	const n = Math.max(1, count);
	const columns = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4;
	return { columns, rows: Math.ceil(n / columns) };
}

/** How wide one picture of the sheet is: the frame's own width, less when the sheet would pass its limit. */
export function sheetCellWidth(count: number, width: number): number {
	const { columns } = sheetGrid(count);
	const cell = Math.min(width, Math.floor(MAX_SHEET_WIDTH / columns));
	return Math.max(2, cell - cell % 2);
}

export const MEDIA_MISSING_MARK = 'VOLT_MEDIA_MISSING';
export const MEDIA_OUT_MARK = 'VOLT_MEDIA_OUT=';
export const MEDIA_FILE_MARK = 'VOLT_MEDIA_FILE=';
export const MEDIA_FACT_MARK = 'VOLT_MEDIA_FACT=';
export const MEDIA_SHEET_NAME = 'sheet.jpg';

const PATH_LINE = `export PATH="$PATH:${MEDIA_EXTRA_PATH}"`;
/** drawtext's own quoting: the label sits in single quotes, where only `:` and `\` need a backslash. */
const LABEL_STYLE = 'x=6:y=6:fontsize=h/14:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=5';

function need(binary: string): string {
	return `command -v ${binary} >/dev/null 2>&1 || { echo "${MEDIA_MISSING_MARK} ${binary}"; exit 127; }`;
}

function drawLabel(text: string): string {
	return `drawtext=text='${text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, '')}':${LABEL_STYLE}`;
}

/** Where a call's pictures go: a folder of its own under the temp folder, printed for the window to read back. */
function outLines(id: string): string[] {
	const safe = id.replace(/[^A-Za-z0-9_-]/g, '');
	return [
		`out="\${TMPDIR:-/tmp}"; out="\${out%/}/volt-media/${safe}"`,
		'mkdir -p "$out/cells" || exit 1',
		`echo "${MEDIA_OUT_MARK}$out"`,
	];
}

/** Tiles the labelled cells into the sheet, and lists what was made. */
function sheetLines(count: number): string[] {
	const { columns, rows } = sheetGrid(count);
	return [
		`if command -v ffmpeg >/dev/null 2>&1; then ffmpeg -v error -y -pattern_type glob -i "$out/cells/*.jpg" -vf ${shellQuote(`tile=${columns}x${rows}:padding=6:margin=6:color=0x202020`)} -frames:v 1 -q:v 3 "$out/${MEDIA_SHEET_NAME}" </dev/null; fi`,
		'rm -rf "$out/cells"',
		`for f in "$out"/*.jpg; do [ -f "$f" ] && echo "${MEDIA_FILE_MARK}$f"; done`,
		'exit 0',
	];
}

/** Runs ffmpeg with `args` (each one word), reporting its progress as `key=value` lines on stdout and only errors on stderr. */
export function ffmpegRunScript(args: readonly string[]): string {
	return [PATH_LINE, need('ffmpeg'), `exec ffmpeg -nostats -v error -progress pipe:1 ${args.map(shellQuote).join(' ')} </dev/null`].join('\n');
}

/** Prints a video's (or an image's) streams as JSON. */
export function ffprobeScript(path: string): string {
	// Only what parseFfprobe reads: a file's tags and chapters can run to many pages.
	const entries = 'format=duration,size,bit_rate,format_name,format_long_name:stream=codec_type,codec_name,pix_fmt,width,height,avg_frame_rate,r_frame_rate,nb_frames,duration,channels,sample_rate:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=rotation';
	return [PATH_LINE, need('ffprobe'), `ffprobe -v error -print_format json -show_entries ${shellQuote(entries)} ${shellQuote(path)}`].join('\n');
}

export function frameFileName(index: number, seconds: number): string {
	return `frame-${String(index + 1).padStart(2, '0')}-${seconds.toFixed(2)}s.jpg`;
}

export function pageFileName(page: number): string {
	return `page-${String(page).padStart(4, '0')}.jpg`;
}

/**
 * Grabs `times` from the video: each as a clean JPEG at most `width` wide, and as a labelled cell of
 * the contact sheet. An ffmpeg built without drawtext makes the same sheet without labels (the text
 * of the result names them in order).
 */
export function videoFramesScript(input: { readonly id: string; readonly path: string; readonly times: readonly number[]; readonly width: number }): string {
	const cell = sheetCellWidth(input.times.length, input.width);
	const scale = `scale='min(${input.width},iw)':-2`;
	const cellScale = `scale=${cell}:-2`;
	const lines = [PATH_LINE, need('ffmpeg'), ...outLines(input.id), `src=${shellQuote(input.path)}`];
	// No line continuations: the script is handed to `sh -c` as one quoted word by whatever shell the user has.
	lines.push([
		'grab() {',
		`  ffmpeg -v error -y -ss "$1" -i "$src" -map 0:v:0 -frames:v 1 -vf ${shellQuote(scale)} -q:v 3 "$out/$2" -map 0:v:0 -frames:v 1 -vf "${cellScale},$3" -q:v 4 "$out/cells/$2" </dev/null 2>/dev/null && return 0`,
		`  ffmpeg -v error -y -ss "$1" -i "$src" -map 0:v:0 -frames:v 1 -vf ${shellQuote(scale)} -q:v 3 "$out/$2" -map 0:v:0 -frames:v 1 -vf ${shellQuote(cellScale)} -q:v 4 "$out/cells/$2" </dev/null`,
		'}',
	].join('\n'));
	input.times.forEach((time, index) => {
		lines.push(`grab ${time.toFixed(3)} ${frameFileName(index, time)} ${shellQuote(drawLabel(formatMediaTimestamp(time)))}`);
	});
	lines.push(...sheetLines(input.times.length));
	return lines.join('\n');
}

/** Scales one image down to `width` and prints nothing else: an image's "frame" is itself. */
export function imageScript(input: { readonly id: string; readonly path: string; readonly width: number }): string {
	return [
		PATH_LINE,
		...outLines(input.id),
		`src=${shellQuote(input.path)}`,
		`if command -v ffmpeg >/dev/null 2>&1; then ffmpeg -v error -y -i "$src" -frames:v 1 -vf ${shellQuote(`scale='min(${input.width},iw)':-2`)} -q:v 3 "$out/image.jpg" </dev/null`,
		// macOS reads HEIC and the rest without ffmpeg.
		`elif command -v sips >/dev/null 2>&1; then sips -s format jpeg -Z ${input.width} "$src" --out "$out/image.jpg" >/dev/null && sips -g pixelWidth -g pixelHeight "$src" | awk ${shellQuote(`/pixelWidth/ { print "${MEDIA_FACT_MARK}Width=" $2 } /pixelHeight/ { print "${MEDIA_FACT_MARK}Height=" $2 }`)}`,
		`else echo "${MEDIA_MISSING_MARK} ffmpeg"; exit 127; fi`,
		'rm -rf "$out/cells"',
		`for f in "$out"/*.jpg; do [ -f "$f" ] && echo "${MEDIA_FILE_MARK}$f"; done`,
		'exit 0',
	].join('\n');
}

/** Prints a PDF's facts: poppler's pdfinfo, or on a Mac without it Spotlight's page count. */
export function pdfInfoScript(path: string): string {
	return [
		PATH_LINE,
		`src=${shellQuote(path)}`,
		'[ -f "$src" ] || { echo "No such file: $src" >&2; exit 2; }',
		'if command -v pdfinfo >/dev/null 2>&1; then pdfinfo "$src"',
		'elif command -v mdls >/dev/null 2>&1; then echo "Pages: $(mdls -raw -name kMDItemNumberOfPages "$src" 2>/dev/null)"',
		`else echo "${MEDIA_MISSING_MARK} pdfinfo"; exit 127; fi`,
	].join('\n');
}

/**
 * Draws `pages` of the PDF as JPEGs at most `width` on their longest side (poppler's pdftoppm), and
 * tiles labelled copies into the contact sheet when ffmpeg is there. Without poppler, a Mac's Quick
 * Look draws the first page only.
 */
export function pdfPagesScript(input: { readonly id: string; readonly path: string; readonly pages: readonly number[]; readonly width: number; readonly aspect: number | undefined }): string {
	const cell = sheetCellWidth(input.pages.length, input.width);
	// Pages of one PDF may differ in size; the sheet's cells may not.
	const aspect = input.aspect && input.aspect > 0.2 && input.aspect < 5 ? input.aspect : 210 / 297;
	const cellHeight = Math.max(2, Math.round(cell / aspect / 2) * 2);
	const box = `scale=${cell}:${cellHeight}:force_original_aspect_ratio=decrease,pad=${cell}:${cellHeight}:(ow-iw)/2:(oh-ih)/2:color=white`;
	const lines = [PATH_LINE, ...outLines(input.id), `src=${shellQuote(input.path)}`];
	lines.push([
		'cell() {',
		'  command -v ffmpeg >/dev/null 2>&1 || return 0',
		`  ffmpeg -v error -y -i "$out/$1" -frames:v 1 -vf "${box},$2" -q:v 4 "$out/cells/$1" </dev/null 2>/dev/null && return 0`,
		`  ffmpeg -v error -y -i "$out/$1" -frames:v 1 -vf ${shellQuote(box)} -q:v 4 "$out/cells/$1" </dev/null`,
		'}',
	].join('\n'));
	lines.push('if command -v pdftoppm >/dev/null 2>&1; then');
	for (const page of input.pages) {
		const name = pageFileName(page);
		lines.push(`  pdftoppm -jpeg -scale-to ${input.width} -f ${page} -l ${page} -singlefile "$src" "$out/${name.replace(/\.jpg$/, '')}" && cell ${name} ${shellQuote(drawLabel(`p${page}`))}`);
	}
	lines.push(
		'elif command -v qlmanage >/dev/null 2>&1 && command -v sips >/dev/null 2>&1; then',
		`  echo "${MEDIA_MISSING_MARK} pdftoppm"`,
		`  qlmanage -t -s ${input.width} -o "$out/cells" "$src" >/dev/null 2>&1`,
		`  for f in "$out"/cells/*.png; do [ -f "$f" ] && sips -s format jpeg "$f" --out "$out/${pageFileName(1)}" >/dev/null; done`,
		'  rm -f "$out"/cells/*.png',
		`  [ -f "$out/${pageFileName(1)}" ] && cell ${pageFileName(1)} ${shellQuote(drawLabel('p1'))}`,
		`else echo "${MEDIA_MISSING_MARK} pdftoppm"; exit 127; fi`,
	);
	lines.push(...sheetLines(input.pages.length));
	return lines.join('\n');
}

/** What a script printed: its folder, the pictures it made, the facts it found and the program it lacked. */
export function parseMediaScriptOutput(stdout: string): { readonly out: string | undefined; readonly files: readonly string[]; readonly missing: string | undefined; readonly facts: ReadonlyMap<string, string> } {
	let out: string | undefined;
	let missing: string | undefined;
	const files: string[] = [];
	const facts = new Map<string, string>();
	for (const raw of stdout.replace(/\r/g, '').split('\n')) {
		const line = raw.trim();
		if (line.startsWith(MEDIA_OUT_MARK)) {
			out = line.slice(MEDIA_OUT_MARK.length);
		} else if (line.startsWith(MEDIA_FILE_MARK)) {
			files.push(line.slice(MEDIA_FILE_MARK.length));
		} else if (line.startsWith(MEDIA_MISSING_MARK)) {
			missing = line.slice(MEDIA_MISSING_MARK.length).trim() || missing;
		} else if (line.startsWith(MEDIA_FACT_MARK)) {
			const [key, value] = line.slice(MEDIA_FACT_MARK.length).split('=');
			if (key && value) {
				facts.set(key, value.trim());
			}
		}
	}
	return { out, files, missing, facts };
}

/** The script as one command line for any shell: `sh` runs it, whatever the user's own shell is. */
export function shCommand(script: string): string {
	return `/bin/sh -c ${shellQuote(script)}`;
}

/** What to tell an agent whose machine lacks `binary`: the package that has it, per system. */
export function missingBinaryMessage(binary: string): string {
	const poppler = binary === 'pdftoppm' || binary === 'pdfinfo';
	const pkg = poppler ? 'poppler' : 'ffmpeg';
	const linux = poppler ? 'poppler-utils' : 'ffmpeg';
	return `${binary} is not installed (looked on PATH, /opt/homebrew/bin and /usr/local/bin). media_inspect needs ${pkg} for this file: install it with \`brew install ${pkg}\` on macOS, \`sudo apt-get install ${linux}\` on Debian or Ubuntu, or \`winget install ${poppler ? 'oschwartz10612.Poppler' : 'Gyan.FFmpeg'}\` on Windows, then call media_inspect again. Ask the user before installing.`;
}

//#endregion

//#region Asked once: the cache

/**
 * A result kept so the same question is not worked out twice: the pictures it made (paths under the
 * temp folder; never their bytes) and what was said about them.
 */
export interface IMediaCacheEntry {
	readonly key: string;
	readonly files: readonly string[];
	readonly text?: string;
	/** The picture sent to the model: one of `files`. */
	readonly image?: string;
	/** A video: the stretch this answer looked at, and how long the file is. */
	readonly seen?: IMediaSeen;
	readonly duration?: number;
}

export const MAX_MEDIA_CACHE = 200;

function keyTime(value: unknown): string {
	if (value === undefined || value === null || value === '') {
		return '';
	}
	const seconds = parseMediaTimestamp(value);
	return seconds === undefined ? String(value).trim().toLowerCase() : String(Math.round(seconds * 1000) / 1000);
}

/** The arguments of a call with what does not change its answer taken out: "0:05", "5s" and 5 are one time, and `count` says nothing next to `at`. */
export function normalizeMediaArgs(args: Pick<IMediaInspectArgs, 'at' | 'count' | 'from' | 'to' | 'width' | 'audio' | 'scenes'>): string {
	return [
		args.at ? `at=${args.at.map(keyTime).join(',')}` : `count=${args.count}`,
		`from=${args.at ? '' : keyTime(args.from)}`,
		`to=${args.at ? '' : keyTime(args.to)}`,
		`width=${args.width}`,
		args.audio ? 'audio' : '',
		args.scenes ? 'scenes' : '',
	].filter(Boolean).join(';');
}

/** One key per file as it is now (a file written again has another time or size) and per question. */
export function mediaCacheKey(path: string, mtime: number, size: number, args: string): string {
	return `${path}|${Math.round(mtime)}|${size}|${args}`;
}

/** Puts `entry` last (newest) and drops the oldest past `max`. */
export function rememberMedia(cache: Map<string, IMediaCacheEntry>, entry: IMediaCacheEntry, max = MAX_MEDIA_CACHE): void {
	cache.delete(entry.key);
	cache.set(entry.key, entry);
	for (const oldest of cache.keys()) {
		if (cache.size <= max) {
			break;
		}
		cache.delete(oldest);
	}
}

/** The cache as it was stored, oldest first; anything else in the list is left out. */
export function parseMediaCache(raw: string | undefined, max = MAX_MEDIA_CACHE): IMediaCacheEntry[] {
	let stored: unknown;
	try {
		stored = raw ? JSON.parse(raw) : [];
	} catch {
		return [];
	}
	const entries: IMediaCacheEntry[] = [];
	for (const item of Array.isArray(stored) ? stored : []) {
		const value = record(item);
		if (value && typeof value.key === 'string' && Array.isArray(value.files) && value.files.every(file => typeof file === 'string')) {
			const seen = record(value.seen);
			entries.push({
				key: value.key, files: value.files as string[],
				...(typeof value.text === 'string' ? { text: value.text } : {}),
				...(typeof value.image === 'string' ? { image: value.image } : {}),
				...(seen && typeof seen.from === 'number' && typeof seen.to === 'number' && typeof seen.frames === 'number' ? { seen: { from: seen.from, to: seen.to, frames: seen.frames, ...(seen.audio === true ? { audio: true } : {}), ...(seen.scenes === true ? { scenes: true } : {}) } } : {}),
				...(typeof value.duration === 'number' ? { duration: value.duration } : {}),
			});
		}
	}
	return entries.slice(-max);
}

//#endregion

//#region What a chat already saw

/** One look a chat took at a file. */
export interface IMediaSeen {
	readonly from: number;
	readonly to: number;
	readonly frames: number;
	readonly audio?: boolean;
	readonly scenes?: boolean;
}

const MAX_SEEN = 12;

/** `seen` added to a chat's looks at one file: the same stretch asked twice is one look. */
export function addMediaSeen(list: readonly IMediaSeen[], seen: IMediaSeen): IMediaSeen[] {
	const same = (a: IMediaSeen) => Math.abs(a.from - seen.from) < 0.05 && Math.abs(a.to - seen.to) < 0.05;
	const before = list.find(same);
	const merged: IMediaSeen = before
		? { from: before.from, to: before.to, frames: Math.max(before.frames, seen.frames), ...(before.audio || seen.audio ? { audio: true } : {}), ...(before.scenes || seen.scenes ? { scenes: true } : {}) }
		: seen;
	return [...list.filter(item => !same(item)), merged].slice(-MAX_SEEN);
}

/** Stretches joined where they touch or overlap, in order. */
export function mergeMediaRanges(ranges: readonly { readonly from: number; readonly to: number }[]): { readonly from: number; readonly to: number }[] {
	const merged: { from: number; to: number }[] = [];
	for (const range of [...ranges].filter(item => item.to >= item.from).sort((a, b) => a.from - b.from)) {
		const last = merged[merged.length - 1];
		if (last && range.from <= last.to + 0.001) {
			last.to = Math.max(last.to, range.to);
		} else {
			merged.push({ from: range.from, to: range.to });
		}
	}
	return merged;
}

/** "0:05", "1:02:03", "0:12.5": a time as short as it can be said. */
function shortTime(seconds: number): string {
	return formatMediaTimestamp(seconds).replace(/\.0$/, '');
}

/** The last line of a result: what this chat has looked at in the file, so it asks for new stretches only. */
export function describeMediaSeen(list: readonly IMediaSeen[], duration: number): string | undefined {
	if (!list.length) {
		return undefined;
	}
	const parts = list.map(seen => {
		const whole = duration > 0 && seen.from <= duration * 0.02 && seen.to >= duration * 0.95;
		const notes = [whole ? 'overview' : '', `${seen.frames} frame${seen.frames === 1 ? '' : 's'}`, seen.audio ? 'audio' : '', seen.scenes ? 'scenes' : ''].filter(Boolean);
		return `${shortTime(seen.from)}-${shortTime(seen.to)} (${notes.join(', ')})`;
	});
	return `Seen so far in this chat: ${parts.join(', ')}.`;
}

//#endregion

//#region Sound and shots, as text

/** Quieter than this for at least `SILENCE_SECONDS` is silence. */
export const SILENCE_NOISE_DB = -35;
export const SILENCE_SECONDS = 0.4;
export const MAX_LOUDNESS_SEGMENTS = 12;
/** A frame this different from the one before it starts a new shot. */
export const SCENE_THRESHOLD = 0.35;
export const MAX_SCENE_CUTS = 60;
const EXIT_FACT = `${MEDIA_FACT_MARK}exit=`;

/** How many equal parts a stretch's loudness is told in. */
export function loudnessSegments(duration: number): number {
	return Math.min(MAX_LOUDNESS_SEGMENTS, Math.max(1, Math.ceil(duration / 2)));
}

function seekArgs(from: number, duration: number | undefined): string {
	return `${from > 0 ? `-ss ${from.toFixed(3)} ` : ''}${duration !== undefined && duration > 0 ? `-t ${duration.toFixed(3)} ` : ''}`;
}

/**
 * One ffmpeg run over the sound of `from`..`from + duration`: silencedetect and volumedetect on all
 * of it, and volumedetect on each of `segments` equal parts. Prints only the numbers.
 */
export function audioAnalysisScript(input: { readonly path: string; readonly from: number; readonly duration: number; readonly segments: number }): string {
	const count = Math.max(1, Math.min(MAX_LOUDNESS_SEGMENTS, Math.floor(input.segments)));
	const step = input.duration / count;
	const graph = [
		`[0:a:0]asplit=${count + 1}[w]${Array.from({ length: count }, (_, index) => `[s${index}]`).join('')}`,
		`[w]silencedetect=noise=${SILENCE_NOISE_DB}dB:d=${SILENCE_SECONDS},volumedetect[ow]`,
		...Array.from({ length: count }, (_, index) => `[s${index}]atrim=start=${(index * step).toFixed(3)}:end=${((index + 1) * step).toFixed(3)},volumedetect[o${index}]`),
	].join(';');
	const maps = ['ow', ...Array.from({ length: count }, (_, index) => `o${index}`)].map(label => `-map ${shellQuote(`[${label}]`)} -f null -`).join(' ');
	return [
		PATH_LINE,
		need('ffmpeg'),
		`{ ffmpeg -hide_banner -nostats ${seekArgs(input.from, input.duration)}-i ${shellQuote(input.path)} -vn -filter_complex ${shellQuote(graph)} ${maps} </dev/null 2>&1; echo "${EXIT_FACT}$?"; } | grep -oE ${shellQuote(`Parsed_volumedetect_[0-9]+|(mean|max)_volume: [-0-9.]+|silence_(start|end): [-0-9.]+|${EXIT_FACT}[0-9]+`)} | head -n 2000`,
		'exit 0',
	].join('\n');
}

export interface IAudioLoudness {
	/** dB; undefined when the part held no sound to measure. */
	readonly mean: number | undefined;
	readonly max: number | undefined;
}

export interface IAudioAnalysis {
	/** In the file's own time. */
	readonly silences: readonly { readonly from: number; readonly to: number }[];
	readonly overall: IAudioLoudness;
	readonly segments: readonly (IAudioLoudness & { readonly from: number; readonly to: number })[];
}

/** What `audioAnalysisScript` printed, read. Undefined when ffmpeg failed. */
export function parseAudioAnalysis(output: string, from: number, duration: number, segments: number): IAudioAnalysis | undefined {
	const exit = new RegExp(`${EXIT_FACT}(\\d+)`).exec(output);
	if (exit && exit[1] !== '0') {
		return undefined;
	}
	const count = Math.max(1, Math.min(MAX_LOUDNESS_SEGMENTS, Math.floor(segments)));
	const loud = new Map<number, { mean?: number; max?: number }>();
	const silences: { from: number; to: number }[] = [];
	let filter: number | undefined;
	let open: number | undefined;
	for (const raw of output.replace(/\r/g, '').split('\n')) {
		const line = raw.trim();
		const parsed = /^Parsed_volumedetect_(\d+)$/.exec(line);
		const level = /^(mean|max)_volume: (-?[\d.]+)$/.exec(line);
		const silence = /^silence_(start|end): (-?[\d.]+)$/.exec(line);
		if (parsed) {
			filter = Number(parsed[1]);
		} else if (level && filter !== undefined) {
			const entry = loud.get(filter) ?? {};
			entry[level[1] as 'mean' | 'max'] = Number(level[2]);
			loud.set(filter, entry);
		} else if (silence?.[1] === 'start') {
			open = Math.max(0, Number(silence[2]));
		} else if (silence && open !== undefined) {
			silences.push({ from: from + open, to: from + Math.min(duration, Number(silence[2])) });
			open = undefined;
		}
	}
	if (open !== undefined) {
		silences.push({ from: from + open, to: from + duration });
	}
	// Filters are numbered as the graph lists them: asplit 0, silencedetect 1, the whole's volumedetect 2, then atrim and volumedetect per part.
	const at = (index: number): IAudioLoudness => ({ mean: loud.get(index)?.mean, max: loud.get(index)?.max });
	const step = duration / count;
	const round = (value: number) => Math.round(value * 1000) / 1000;
	return {
		silences: silences.filter(range => range.to > range.from).map(range => ({ from: round(range.from), to: round(range.to) })),
		overall: at(2),
		segments: Array.from({ length: count }, (_, index) => ({ from: round(from + index * step), to: round(from + (index + 1) * step), ...at(4 + index * 2) })),
	};
}

function decibels(value: number | undefined): string {
	return value === undefined ? 'none' : `${Math.round(value * 10) / 10} dB`;
}

/** A stretch's sound in a few lines: how loud, where silent, and each part's level. */
export function describeAudioAnalysis(analysis: IAudioAnalysis, from: number, duration: number): string {
	const lines = [`Sound, ${shortTime(from)}-${shortTime(from + duration)}: mean ${decibels(analysis.overall.mean)}, peak ${decibels(analysis.overall.max)}.`];
	lines.push(analysis.silences.length
		? `Silent (below ${SILENCE_NOISE_DB} dB for ${SILENCE_SECONDS} s or more): ${analysis.silences.map(range => `${formatMediaTimestamp(range.from)}-${formatMediaTimestamp(range.to)} (${Math.round((range.to - range.from) * 10) / 10} s)`).join(', ')}.`
		: `No stretch is silent (below ${SILENCE_NOISE_DB} dB for ${SILENCE_SECONDS} s or more).`);
	if (analysis.segments.length > 1) {
		lines.push(`Loudness by part (mean/peak dB): ${analysis.segments.map(part => `${shortTime(part.from)}-${shortTime(part.to)} ${part.mean === undefined ? 'none' : `${Math.round(part.mean)}/${Math.round(part.max ?? part.mean)}`}`).join(', ')}.`);
	}
	return lines.join('\n');
}

/** One ffmpeg run that prints the time of every frame that starts a new shot in `from`..`from + duration` (the whole file without a duration). */
export function sceneCutsScript(input: { readonly path: string; readonly from: number; readonly duration: number | undefined }): string {
	return [
		PATH_LINE,
		need('ffmpeg'),
		`{ ffmpeg -hide_banner -nostats ${seekArgs(input.from, input.duration)}-i ${shellQuote(input.path)} -an -vf ${shellQuote(`scale=320:-2,select='gt(scene,${SCENE_THRESHOLD})',showinfo`)} -f null - </dev/null 2>&1; echo "${EXIT_FACT}$?"; } | grep -oE ${shellQuote(`pts_time:[0-9.]+|${EXIT_FACT}[0-9]+`)} | head -n 500`,
		'exit 0',
	].join('\n');
}

/** The shot changes `sceneCutsScript` printed, in the file's own time, at most `MAX_SCENE_CUTS`. Undefined when ffmpeg failed. */
export function parseSceneCuts(output: string, from: number): { readonly cuts: readonly number[]; readonly more: boolean } | undefined {
	const exit = new RegExp(`${EXIT_FACT}(\\d+)`).exec(output);
	if (exit && exit[1] !== '0') {
		return undefined;
	}
	const cuts = [...output.matchAll(/pts_time:([\d.]+)/g)].map(match => Math.round((from + Number(match[1])) * 1000) / 1000).filter(time => Number.isFinite(time));
	return { cuts: cuts.slice(0, MAX_SCENE_CUTS), more: cuts.length > MAX_SCENE_CUTS };
}

export function describeSceneCuts(found: { readonly cuts: readonly number[]; readonly more: boolean }, from: number, to: number): string {
	return found.cuts.length
		? `Shot changes in ${shortTime(from)}-${shortTime(to)} (${found.cuts.length}${found.more ? ', the first of more' : ''}): ${found.cuts.map(formatMediaTimestamp).join(', ')}.`
		: `No shot change in ${shortTime(from)}-${shortTime(to)}: it is one shot.`;
}

/** Where each shot starts: the stretch's start, then every change. */
export function shotStarts(cuts: readonly number[], from: number, count: number): number[] {
	return [from, ...cuts.filter(cut => cut > from + 0.05)].slice(0, Math.max(1, count));
}

//#endregion
