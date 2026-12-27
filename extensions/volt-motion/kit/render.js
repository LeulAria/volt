/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The renderer inside a film's page. It asks the film for any second, blends the moments a shutter
// would see, encodes with Chromium's own encoder, and measures what stills cannot show.

import { ArrayBufferTarget, Muxer } from 'volt/mp4.js';
import { measure, mix, RATE } from 'volt/sound.js';

const volt = window.__volt;
const pause = () => new Promise(resolve => volt.real.timeout(resolve, 0));
const film = () => window.film;

//#region Asking for a moment

/** What the page is: a film (`seek`), or a page stepped by its own clock. */
export async function describe(options = {}) {
	await volt.ready();
	const made = film();
	const root = document.documentElement;
	const width = made?.width ?? options.width ?? window.innerWidth;
	const height = made?.height ?? options.height ?? window.innerHeight;
	return {
		film: !!made, width, height, fps: made?.fps ?? options.fps ?? 60,
		duration: made?.duration ?? options.duration ?? (Number(root.dataset.duration) || 5),
		/** The picture is one canvas: it can be read on the GPU. Else the page is photographed. */
		direct: !!made?.canvas, sound: !!made?.score, loop: !!made?.loop, marks: made?.marks ?? {}, errors: volt.errors,
		/** A deck: this many slides, one per second. */
		...(made?.pages ? { pages: made.pages } : {}),
	};
}

export async function seek(t) {
	volt.step?.(t);
	const made = film();
	if (made) { await made.seek(Math.max(0, Math.min(t, made.duration))); await made.stage?.drawn; }
}

function stageOf() { return film()?.stage; }

//#endregion
//#region Blending the moments of one frame

const QUAD = '#version 300 es\nin vec2 p; out vec2 uv; void main() { uv = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }';

/** Adds pictures up in linear light, the way film does, so bright things streak and dark ones do not. */
class Blend {
	constructor(width, height) {
		this.canvas = document.createElement('canvas');
		this.canvas.width = width;
		this.canvas.height = height;
		const gl = this.gl = this.canvas.getContext('webgl2', { alpha: false, preserveDrawingBuffer: true, antialias: false });
		gl.getExtension('EXT_color_buffer_float');
		gl.getExtension('EXT_float_blend');
		const program = fragment => {
			const made = gl.createProgram();
			for (const [type, source] of [[gl.VERTEX_SHADER, QUAD], [gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float; uniform sampler2D map; uniform float k; in vec2 uv; out vec4 color; ${fragment}`]]) {
				const shader = gl.createShader(type);
				gl.shaderSource(shader, source);
				gl.compileShader(shader);
				gl.attachShader(made, shader);
			}
			gl.linkProgram(made);
			return { made, k: gl.getUniformLocation(made, 'k') };
		};
		this.adding = program('void main() { color = vec4(pow(texture(map, uv).rgb, vec3(2.2)) * k, 1.); }');
		this.showing = program('void main() { color = vec4(pow(texture(map, uv).rgb, vec3(1. / 2.2)), 1.); }');
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		const texture = () => {
			const made = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, made);
			for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) { gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR); }
			for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) { gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE); }
			return made;
		};
		this.source = texture();
		this.sum = texture();
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
		this.buffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sum, 0);
		gl.viewport(0, 0, width, height);
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
	}

	start() {
		const { gl } = this;
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.buffer);
		gl.clearColor(0, 0, 0, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
	}

	add(picture, weight) {
		const { gl } = this;
		gl.bindTexture(gl.TEXTURE_2D, this.source);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE);
		gl.useProgram(this.adding.made);
		gl.uniform1f(this.adding.k, weight);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	finish() {
		const { gl } = this;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.disable(gl.BLEND);
		gl.bindTexture(gl.TEXTURE_2D, this.sum);
		gl.useProgram(this.showing.made);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		return this.canvas;
	}
}

/** Draws the frame that starts at t: `samples` moments over half the frame's time (a 180 degree shutter). */
async function expose(blend, t, fps, samples, picture) {
	if (samples <= 1) { return picture(t); }
	blend.start();
	for (let i = 0; i < samples; i++) {
		blend.add(await picture(t + (i / samples) * 0.5 / fps), 1 / samples);
	}
	return blend.finish();
}

const direct = async t => { await seek(t); return film().canvas; };

/** Pictures the main process takes of a page that is not one canvas, asked for by time. */
async function photographed(t) {
	const response = await fetch(`/~photo/${encodeURIComponent(volt.job)}?t=${t}`);
	if (!response.ok) { throw new Error(await response.text()); }
	return createImageBitmap(await response.blob());
}

//#endregion

async function send(name, body) {
	const response = await fetch(`/~out/${encodeURIComponent(volt.job)}/${name}`, { method: 'POST', body });
	if (!response.ok) { throw new Error(`The file could not be written: ${await response.text()}`); }
}

function wav(buffer) {
	const frames = buffer.length, data = new DataView(new ArrayBuffer(44 + frames * 4));
	const text = (at, value) => [...value].forEach((c, i) => data.setUint8(at + i, c.charCodeAt(0)));
	text(0, 'RIFF'); data.setUint32(4, 36 + frames * 4, true); text(8, 'WAVEfmt ');
	data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 2, true);
	data.setUint32(24, RATE, true); data.setUint32(28, RATE * 4, true); data.setUint16(32, 4, true); data.setUint16(34, 16, true);
	text(36, 'data'); data.setUint32(40, frames * 4, true);
	const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
	for (let i = 0; i < frames; i++) {
		data.setInt16(44 + i * 4, Math.max(-1, Math.min(1, left[i])) * 32767, true);
		data.setInt16(46 + i * 4, Math.max(-1, Math.min(1, right[i])) * 32767, true);
	}
	return data.buffer;
}

/**
 * The film as H.264, plus its sound. The sound goes into the file when this machine's Chromium can write
 * AAC; else it is handed over as a WAV for the main process to add.
 */
export async function video(options) {
	const about = options.about;
	const fps = options.fps ?? about.fps;
	const from = options.from ?? 0, to = Math.min(options.to ?? about.duration, about.duration);
	const scale = options.scale ?? 1;
	const even = value => Math.round(value / 2) * 2;
	const width = even(about.width * scale), height = even(about.height * scale);
	const picture = about.direct ? direct : photographed;
	if (about.direct) { stageOf()?.resolution(scale); }
	const total = Math.max(1, Math.round((to - from) * fps));
	const samples = options.samples ?? 1;
	const blend = new Blend(width, height);

	const sound = about.sound && options.sound !== false ? await mix(film(), options.loudness ?? -14) : undefined;
	const first = Math.round(from * RATE), length = Math.round((to - from) * RATE);
	const part = sound && new AudioBuffer({ length, numberOfChannels: 2, sampleRate: RATE });
	if (part) { for (const c of [0, 1]) { part.copyToChannel(sound.buffer.getChannelData(c).subarray(first, first + length), c); } }
	const aac = part && await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate: 256000 }).then(result => result.supported, () => false);

	const target = new ArrayBufferTarget();
	const muxer = new Muxer({
		target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
		video: { codec: 'avc', width, height, frameRate: fps },
		...(aac ? { audio: { codec: 'aac', numberOfChannels: 2, sampleRate: RATE } } : {}),
	});
	let failure;
	const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: error => { failure = error; } });
	const pixels = width * height;
	const config = {
		codec: pixels * fps > 1920 * 1088 * 60 ? 'avc1.640034' : 'avc1.640033', width, height, framerate: fps,
		// Grain and gradients fall apart at stream bitrates; sites compress it again anyway.
		bitrate: Math.round(Math.min(90e6, Math.max(6e6, pixels * fps * (options.draft ? 0.1 : 0.22)))),
		bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' },
	};
	if (!(await VideoEncoder.isConfigSupported(config)).supported) {
		throw new Error(`This machine cannot encode ${width}x${height} at ${fps} fps as H.264. Try a smaller scale.`);
	}
	encoder.configure(config);
	const started = volt.real.now();
	for (let i = 0; i < total; i++) {
		if (failure) { throw failure; }
		if (volt.cancelled) { throw new Error('Cancelled.'); }
		// The last frames of a loop look past the end into its start.
		const frame = new VideoFrame(await expose(blend, from + i / fps, fps, samples, picture), { timestamp: Math.round(i * 1e6 / fps), duration: Math.round(1e6 / fps) });
		encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
		frame.close();
		volt.progress = { done: i + 1, total, seconds: (volt.real.now() - started) / 1000 };
		if (i % 3 === 0) { await pause(); }
		while (encoder.encodeQueueSize > 8) { await pause(); }
	}
	await encoder.flush();
	if (failure) { throw failure; }
	if (aac) {
		const audio = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: error => { failure = error; } });
		audio.configure({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate: 256000 });
		for (let at = 0; at < length; at += 4800) {
			const count = Math.min(4800, length - at), data = new Float32Array(count * 2);
			data.set(part.getChannelData(0).subarray(at, at + count), 0);
			data.set(part.getChannelData(1).subarray(at, at + count), count);
			audio.encode(new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round(at * 1e6 / RATE), data }));
		}
		await audio.flush();
		if (failure) { throw failure; }
	}
	muxer.finalize();
	if (part && !aac) { await send('sound', wav(part)); }
	await send('video', target.buffer);
	return { width, height, fps, frames: total, samples, bytes: target.buffer.byteLength, seconds: (volt.real.now() - started) / 1000, ...(sound ? { loudness: sound.loudness, peak: sound.peak } : {}), sound: part ? aac ? 'inside' : 'beside' : 'none' };
}

/** Labelled frames in one picture. */
export async function sheet({ about, times, cell = 640, samples = 1 }) {
	const picture = about.direct ? direct : photographed;
	const scale = Math.min(1, cell / Math.max(about.width, about.height) * 1.25);
	if (about.direct) { stageOf()?.resolution(scale); }
	const columns = times.length === 1 ? 1 : times.length <= 4 ? 2 : about.height > about.width ? Math.min(6, times.length) : times.length <= 9 ? 3 : 4;
	const w = Math.round(cell * Math.min(1, about.width / about.height)), h = Math.round(w * about.height / about.width);
	const canvas = document.createElement('canvas');
	const gap = 6, rows = Math.ceil(times.length / columns);
	canvas.width = columns * (w + gap) + gap;
	canvas.height = rows * (h + gap) + gap;
	const context = canvas.getContext('2d');
	context.fillStyle = '#1b1b1b';
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.imageSmoothingQuality = 'high';
	const blend = samples > 1 ? new Blend(Math.round(about.width * (about.direct ? scale : 1)), Math.round(about.height * (about.direct ? scale : 1))) : undefined;
	for (const [i, t] of times.entries()) {
		const x = gap + (i % columns) * (w + gap), y = gap + Math.floor(i / columns) * (h + gap);
		context.drawImage(await expose(blend, t, about.fps, samples, picture), x, y, w, h);
		if (times.length > 1) {
			const label = `${t.toFixed(2)}s`;
			context.font = '600 15px "Geist Mono", ui-monospace, monospace';
			context.fillStyle = 'rgba(0, 0, 0, 0.66)';
			context.fillRect(x, y, context.measureText(label).width + 14, 24);
			context.fillStyle = '#fff';
			context.fillText(label, x + 7, y + 17);
		}
		await pause();
	}
	return (await blobText(await new Promise(resolve => canvas.toBlob(resolve, times.length === 1 ? 'image/png' : 'image/jpeg', 0.92))));
}

/** One moment at full size, `scale` image pixels per film pixel, written as a PNG. */
export async function still({ about, t, scale = 2 }) {
	if (!about.direct) { return undefined; }
	const stage = stageOf();
	if (stage) { stage.resolution(scale); }
	const canvas = await direct(t);
	await send('image', await new Promise(resolve => canvas.toBlob(resolve, 'image/png')));
	return { width: canvas.width, height: canvas.height };
}

const blobText = blob => new Promise(resolve => {
	const reader = new FileReader();
	reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
	reader.readAsDataURL(blob);
});

//#region Checks

const W = 96, H = 54;

const FILLER = /lorem ipsum|your (?:headline|text|title|logo|brand|company|product)(?: here)?\b|\b(?:first|second|third|another) (?:thing|item|feature|point)\b|\b(?:feature|item|card|step|title|option|label|user|project) (?:one|two|three|[1-9a-c])\b|john doe|jane doe|\bacme\b|\bfoo\b|placeholder|coming soon|\bxx+\b|\[[a-z ]+\]/gi;
const lift = value => value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
const HUES = ['red', 'orange', 'yellow', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'violet', 'magenta', 'rose'];

/**
 * A still, a set of cards or printed pages, measured for where it is seen: what a designer checks with a ruler
 * and by stepping back. Problems are things a viewer would trip over; facts are for the maker's own judgement.
 * @param {{ about: object, at?: number, slices?: number, use?: 'feed' | 'print' | 'screen' }} options
 */
async function design({ about, at = 0, slices = 1, use = 'feed' }) {
	const problems = [], facts = [];
	const stage = stageOf();
	stage?.resolution(Math.min(1, 1600 / about.width));
	const shot = about.direct ? await direct(at) : await photographed(at);
	const count = Math.max(1, Math.round(slices)), wide = about.width / count, high = about.height;
	const piece = count > 1 ? (use === 'print' ? 'page' : 'card') : 'picture';
	const named = i => count > 1 ? `${piece} ${i + 1}` : `the ${piece}`;
	const cardOf = word => Math.max(0, Math.min(count - 1, Math.floor((word.x + word.width / 2) / wide)));
	const quote = word => `"${word.text.trim().replace(/\s+/g, ' ').slice(0, 40)}"`;

	// The picture, small: per piece, how much is in it and which colours.
	const small = document.createElement('canvas');
	small.width = 96 * count;
	small.height = Math.max(8, Math.round(96 * high / wide));
	const context = small.getContext('2d', { willReadFrequently: true });
	context.drawImage(shot, 0, 0, small.width, small.height);
	const hues = new Float32Array(12);
	let coloured = 0, pixels = 0;
	for (let i = 0; i < count; i++) {
		const data = context.getImageData(i * 96, 0, 96, small.height).data;
		let mean = 0, black = 0, white = 0;
		for (let k = 0; k < data.length; k += 4) {
			mean += (0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2]) / 255;
			if (data[k] < 3 && data[k + 1] < 3 && data[k + 2] < 3) { black++; } else if (data[k] > 252 && data[k + 1] > 252 && data[k + 2] > 252) { white++; }
		}
		mean /= data.length / 4;
		// A ground straight from the picker: nothing printed, lit or photographed is ever exactly that.
		if (use !== 'print' && Math.max(black, white) / (data.length / 4) > 0.45) { problems.push(`${Math.round(Math.max(black, white) / (data.length / 4) * 100)}% of ${named(i)} is pure ${black > white ? 'black (#000)' : 'white (#fff)'}. Tint the ground toward the accent (#0d0e12, #f4f2ee) and give it light or grain, unless a flat ground is the point.`); }
		let spread = 0;
		for (let k = 0; k < data.length; k += 4) {
			const r = data[k] / 255, g = data[k + 1] / 255, b = data[k + 2] / 255;
			spread += Math.abs(0.2126 * r + 0.7152 * g + 0.0722 * b - mean);
			const most = Math.max(r, g, b), least = Math.min(r, g, b), chroma = most - least;
			pixels++;
			if (chroma > 0.22 && most > 0.18) {
				const hue = (most === r ? ((g - b) / chroma + 6) % 6 : most === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4) / 6;
				hues[Math.round(hue * 12) % 12] += 1;
				coloured++;
			}
		}
		if (spread / (data.length / 4) < 0.012) { problems.push(`${named(i)[0].toUpperCase()}${named(i).slice(1)} is one flat field with nothing in it.`); }
	}
	// Neighbouring hues are one family (a lit blue runs from cyan to indigo).
	const families = [];
	for (let i = 0; i < 12; i++) {
		const share = hues[i] / pixels;
		if (share < 0.012) { continue; }
		const last = families[families.length - 1];
		if (last && last.to === i - 1) { last.to = i; last.share += share; if (share > last.top) { last.top = share; last.name = HUES[i]; } } else { families.push({ from: i, to: i, share, top: share, name: HUES[i] }); }
	}
	if (families.length > 1 && families[0].from === 0 && families[families.length - 1].to === 11) {
		const tail = families.pop();
		families[0].share += tail.share;
		if (tail.top > families[0].top) { families[0].name = tail.name; }
	}
	families.sort((a, b) => b.share - a.share);
	facts.push(families.length ? `Colour: ${families.length} famil${families.length === 1 ? 'y' : 'ies'} (${families.slice(0, 5).map(family => `${family.name} ${Math.round(family.share * 100)}%`).join(', ')}); ${Math.round((1 - coloured / pixels) * 100)}% is neutral.${families.length >= 5 ? ' That is many for one design: a field, an ink and one accent is the usual limit, unless it is a photograph.' : ''}` : 'Colour: neutral throughout.');

	// How small type may be where this is seen.
	const least = use === 'print' ? wide * 7 / (wide > high ? 842 : 595) : use === 'screen' ? high * 0.02 : wide * 0.0185;
	// A pictured thing with writing on it (a receipt, a ticket, a screen) is a picture, not copy: many small pieces
	// in one layer. On a printed page that is simply the text, so there everything counts. A band of type that runs
	// across several cards is a ticker and is meant to be cut.
	const all = (stage?.words() ?? []).filter(word => word.width > 0 && word.height > 0 && word.text.trim());
	const pictured = new Set();
	if (use !== 'print') {
		const byLayer = new Map();
		for (const word of all) { if (word.layer !== undefined) { byLayer.set(word.layer, [...(byLayer.get(word.layer) ?? []), word]); } }
		for (const [layer, group] of byLayer) {
			const sizes = group.map(word => word.size).sort((a, b) => a - b);
			if (group.length > 14 && sizes[Math.floor(sizes.length / 2)] < least * 1.6) { pictured.add(layer); }
		}
	}
	const words = all.filter(word => !pictured.has(word.layer) && !(count > 1 && word.width > wide * 1.5));
	if (all.length > words.length) { facts.push(`${all.length - words.length} pieces of small writing were taken as part of a pictured thing or a running band, and not measured as copy. Mark such things with data-ui yourself to be sure.`); }
	if (!words.length) {
		facts.push(stage ? 'No type found in it.' : 'The page is not a Stage: type and layout were not measured, only the picture.');
		return { problems, facts, seconds: about.duration };
	}

	const tiny = words.filter(word => word.size < least * 0.97).sort((a, b) => a.size - b.size);
	if (tiny.length) {
		problems.push(`Type too small ${use === 'print' ? 'to print (7 pt is the least)' : use === 'screen' ? 'for a screen' : 'for a feed'}: ${tiny.slice(0, 4).map(word => `${quote(word)} ${Math.round(word.size)}px`).join(', ')}${tiny.length > 4 ? ` and ${tiny.length - 4} more` : ''}. ${Math.round(least)}px is the least here.`);
	}
	const sizes = words.map(word => word.size).sort((a, b) => b - a), largest = sizes[0], smallest = sizes[sizes.length - 1];
	const steps = sizes.filter((size, i) => i === 0 || sizes[i - 1] / size > 1.12).length;
	if (words.length >= 2 && largest / smallest < (use === 'print' ? 2 : 2.4)) {
		problems.push(`No hierarchy: the largest type (${Math.round(largest)}px) is only ${(largest / smallest).toFixed(1)} times the smallest. One thing should lead by 3 to 8 times.`);
	}
	if (steps > 5) { problems.push(`${steps} sizes of type. A scale has 3 or 4: merge the ones that are nearly the same.`); }
	facts.push(`Type: ${steps} size${steps === 1 ? '' : 's'}, ${Math.round(largest)}px to ${Math.round(smallest)}px.`);
	if (use === 'feed') {
		for (let i = 0; i < count; i++) {
			const lead = Math.max(0, ...words.filter(word => cardOf(word) === i).map(word => word.size));
			if (lead && lead * 300 / wide < 13) { problems.push(`At thumbnail size (300 px) the largest type on ${named(i)} is ${Math.round(lead * 300 / wide)}px: nobody reads it while scrolling. ${Math.round(wide * 0.075)}px or more makes a hook.`); }
		}
	}

	// Against its ground.
	const look = document.createElement('canvas');
	look.width = Math.min(1600, about.width);
	look.height = Math.round(look.width * high / about.width);
	const looking = look.getContext('2d', { willReadFrequently: true });
	const k = look.width / about.width;
	const faint = [];
	for (const word of words) {
		looking.fillStyle = '#000';
		looking.fillStyle = Array.isArray(word.color) ? `rgb(${word.color.slice(0, 3).map(value => Math.round(value * 255)).join(',')})` : word.color ?? '#000';
		looking.fillRect(0, 0, 1, 1);
		const own = [...looking.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => lift(value / 255));
		const ink = 0.2126 * own[0] + 0.7152 * own[1] + 0.0722 * own[2];
		looking.drawImage(shot, 0, 0, look.width, look.height);
		const pad = Math.max(2, word.size * 0.3), found = [];
		for (const y of [word.y - pad, word.y + word.height]) {
			const box = [word.x * k, y * k, Math.max(1, word.width * k), Math.max(1, pad * k)].map(Math.round);
			if (box[1] < 0 || box[1] + box[3] > look.height || box[0] < 0 || box[0] + box[2] > look.width) { continue; }
			const data = looking.getImageData(...box).data;
			// The middle value, not the mean: the strip beside a line of type also holds the tips of the next line's letters.
			const lights = new Float32Array(data.length / 4);
			for (let i = 0; i < data.length; i += 4) { lights[i / 4] = 0.2126 * lift(data[i] / 255) + 0.7152 * lift(data[i + 1] / 255) + 0.0722 * lift(data[i + 2] / 255); }
			lights.sort();
			const ground = lights[lights.length >> 1];
			found.push((Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05));
		}
		const stands = found.length ? Math.min(...found) : undefined;
		const need = word.size > least * 2.2 ? 2.6 : 4;
		if (stands !== undefined && stands < need) { faint.push([word, stands, need]); }
	}
	faint.sort((a, b) => a[1] - b[1]);
	if (faint.length) { problems.push(`Hard to read against what is behind: ${faint.slice(0, 4).map(([word, stands, need]) => `${quote(word)} ${stands.toFixed(1)}:1 (needs ${need === 4 ? '4.5' : '3'}:1)`).join(', ')}${faint.length > 4 ? ` and ${faint.length - 4} more` : ''}. Darken or quiet the ground there, or change the ink.`); }

	// Edges and cuts.
	const edge = Math.min(wide, high) * 0.03, cut = [], close = [];
	for (const word of words) {
		const i = cardOf(word), left = word.x - i * wide, right = (i + 1) * wide - (word.x + word.width);
		const display = word.size > high * 0.16;
		if (count > 1 && (left < -2 || right < -2)) {
			if (!display) { cut.push(word); }
		} else if (!display && (left < edge || right < edge || word.y < edge || word.y + word.height > high - edge)) {
			close.push(word);
		}
	}
	if (cut.length) { problems.push(`Cut in two between ${piece}s: ${cut.slice(0, 4).map(quote).join(', ')}. Only very large type may cross a cut on purpose.`); }
	if (close.length) { problems.push(`Closer than ${Math.round(edge)}px to an edge${count > 1 ? ' or cut' : ''}: ${close.slice(0, 4).map(quote).join(', ')}${close.length > 4 ? ` and ${close.length - 4} more` : ''}.${use === 'print' ? ' A trimmer or a fold takes that much.' : ''}`); }

	// How much is said, and how many places it starts from.
	const most = use === 'print' ? 260 : use === 'screen' ? 70 : 38;
	for (let i = 0; i < count; i++) {
		const mine = words.filter(word => cardOf(word) === i);
		const said = mine.reduce((sum, word) => sum + word.text.trim().split(/\s+/).length, 0);
		if (said > most) { problems.push(`${said} words on ${named(i)}: ${use === 'feed' ? 'a card carries one idea in under ' + most : 'more than is read there (' + most + ')'}. Cut, or move some to the next.`); }
		const covered = mine.reduce((sum, word) => sum + word.width * word.height, 0) / (wide * high);
		if (covered > (use === 'print' ? 0.62 : 0.5)) { problems.push(`Type covers ${Math.round(covered * 100)}% of ${named(i)}: the eye has nowhere to rest.`); }
		const starts = [];
		for (const word of mine.filter(word => word.size < high * 0.16)) {
			if (!starts.some(x => Math.abs(x - word.x) < wide * 0.012)) { starts.push(word.x); }
		}
		if (mine.length >= 6 && starts.length > Math.max(4, mine.length * 0.6)) { problems.push(`Type on ${named(i)} starts at ${starts.length} different left edges. Line things up on 2 or 3.`); }
	}
	const pictographs = [...new Set(words.flatMap(word => word.text.match(/\p{Extended_Pictographic}\uFE0F?/gu) ?? []))];
	if (pictographs.length) { problems.push(`Emoji in the copy: ${pictographs.slice(0, 6).join(' ')}. Draw icons from one set (icon()), or say it in words.`); }
	if (count === 1 && use !== 'print') {
		const blocks = words.filter(word => word.text.trim().length > 1 && word.size < high * 0.16);
		if (blocks.length >= 4 && blocks.every(word => Math.abs(word.x + word.width / 2 - wide / 2) < wide * 0.02)) { problems.push(`All ${blocks.length} pieces of type sit on the centre line. That is the default, not a layout: set them on a left edge, or let one thing break the axis.`); }
	}
	const filler = words.map(word => word.text).join('\n').match(FILLER);
	if (filler) { problems.push(`Filler text: ${[...new Set(filler.map(text => text.toLowerCase()))].slice(0, 6).map(text => `"${text}"`).join(', ')}. Write what the real thing would say.`); }
	facts.push(`Measured for ${use === 'feed' ? 'a feed' : use === 'print' ? 'print' : 'a screen'}${count > 1 ? `, ${count} ${piece}s of ${Math.round(wide)}x${high}` : `, ${about.width}x${high}`}. These are measurements, not taste: look at the picture for composition, and keep anything here that the design means.`);
	return { problems, facts, seconds: about.duration };
}

/** Every slide of a deck through the design review for a screen, then what only the whole deck shows. */
async function slidesCheck(about) {
	const problems = [], facts = [];
	for (let i = 0; i < about.pages; i++) {
		const one = await design({ about, at: i + 0.5, use: 'screen' });
		problems.push(...one.problems.map(problem => `Slide ${i + 1}: ${problem}`));
		await pause();
	}
	const whole = film().review?.() ?? { problems: [], facts: [] };
	const all = [...whole.problems, ...problems];
	facts.push(...whole.facts, 'Each slide was measured for a screen seen across a room (type size, contrast, edges, words). Look at the sheet for composition, and keep anything listed here that the design means.');
	return { problems: all.slice(0, 30), facts: all.length > 30 ? [...facts, `${all.length - 30} more were found; fix these first and check again.`] : facts, seconds: about.duration };
}

/** Looks at the whole film small and reports, with times, what a few stills would miss. One frame gets a design review. */
export async function check({ about, at, slices, use }) {
	if (about.pages && typeof at !== 'number') { return slidesCheck(about); }
	if (about.duration <= 1.001 || typeof at === 'number') {
		return design({ about, at: at ?? 0, slices, use });
	}
	const picture = about.direct ? direct : photographed;
	if (about.direct) { stageOf()?.resolution(Math.min(1, 480 / about.width)); }
	const small = document.createElement('canvas');
	small.width = W;
	small.height = H;
	const context = small.getContext('2d', { willReadFrequently: true });
	const read = async t => {
		context.drawImage(await picture(t), 0, 0, W, H);
		const data = context.getImageData(0, 0, W, H).data, out = new Float32Array(W * H * 3);
		for (let i = 0, k = 0; i < data.length; i += 4) { out[k++] = data[i] / 255; out[k++] = data[i + 1] / 255; out[k++] = data[i + 2] / 255; }
		return out;
	};
	const apart = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) { sum += Math.abs(a[i] - b[i]); } return sum / a.length; };
	const luma = a => { let sum = 0; for (let i = 0; i < a.length; i += 3) { sum += 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2]; } return sum / (a.length / 3); };
	const spread = a => { const mean = luma(a); let sum = 0; for (let i = 0; i < a.length; i += 3) { sum += Math.abs(0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2] - mean); } return sum / (a.length / 3); };

	const rate = Math.min(30, about.fps), count = Math.max(2, Math.floor(about.duration * rate));
	const problems = [], facts = [];
	const change = [], light = [], words = new Map();
	const seen = document.createElement('canvas');
	seen.width = 480;
	seen.height = Math.round(480 * about.height / about.width);
	const looking = seen.getContext('2d', { willReadFrequently: true });
	/** How far type stands off what is behind it, at its worst third: 1 is invisible, 3 is the least for large type. */
	const contrast = (shot, word) => {
		if (!word.color) { return undefined; }
		looking.fillStyle = word.color;
		looking.fillRect(0, 0, 1, 1);
		const own = [...looking.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => lift(value / 255));
		const ink = 0.2126 * own[0] + 0.7152 * own[1] + 0.0722 * own[2];
		looking.drawImage(shot, 0, 0, seen.width, seen.height);
		const k = seen.width / about.width, pad = word.size * 0.35;
		const columns = Math.max(3, Math.min(12, Math.round(word.width / Math.max(1, word.size) / 0.9)));
		const found = [];
		for (let c = 0; c < columns; c++) {
			// The strips just above and below the letters show the ground without the letters.
			const values = [];
			for (const y of [word.y - pad, word.y + word.height]) {
				const box = [(word.x + c * word.width / columns) * k, y * k, Math.max(1, word.width / columns * k), Math.max(1, pad * k)].map(Math.round);
				if (box[1] < 0 || box[1] + box[3] > seen.height || box[0] < 0 || box[0] + box[2] > seen.width) { continue; }
				const data = looking.getImageData(...box).data;
				let sum = 0;
				for (let i = 0; i < data.length; i += 4) { sum += 0.2126 * lift(data[i] / 255) + 0.7152 * lift(data[i + 1] / 255) + 0.0722 * lift(data[i + 2] / 255); }
				values.push(sum / (data.length / 4));
			}
			for (const ground of values) { found.push((Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05)); }
		}
		found.sort((a, b) => a - b);
		return found.length ? found[Math.floor(found.length * 0.2)] : undefined;
	};
	let last, first;
	for (let i = 0; i < count; i++) {
		const t = i / rate;
		const now = await read(t);
		if (last) { change.push([t, apart(last, now)]); } else { first = now; }
		light.push([t, luma(now), spread(now)]);
		for (const word of film()?.words?.(t) ?? stageOf()?.words().filter(word => !word.laid) ?? []) {
			const known = words.get(word.text) ?? { ...word, from: t, to: t, out: 0, faint: 0 };
			known.to = t;
			known.size = Math.max(known.size, word.size);
			const outside = word.x < about.width * 0.02 || word.y < about.height * 0.02 || word.x + word.width > about.width * 0.98 || word.y + word.height > about.height * 0.98;
			if (outside) { known.out += 1 / rate; }
			const stands = i % 3 === 0 && about.direct ? contrast(film().canvas, word) : undefined;
			if (stands !== undefined && stands < 2.6) { known.faint += 3 / rate; known.faintAt ??= t; known.least = Math.min(known.least ?? 99, stands); }
			words.set(word.text, known);
		}
		last = now;
		volt.progress = { done: i + 1, total: count };
		if (i % 8 === 0) { await pause(); }
	}
	const s = value => `${value.toFixed(2)}s`;

	// The same second must always look the same, whatever was drawn before it.
	for (const t of [about.duration * 0.37, about.duration * 0.71]) {
		const once = await read(t);
		await read(about.duration * 0.93);
		await read(about.duration * 0.05);
		const twice = await read(t);
		if (apart(once, twice) > 0.0015) {
			problems.push(`seek(${t.toFixed(2)}) draws a different picture when called again: something remembers the last frame. Work everything out from t (rand(seed), closed-form springs), not from variables that add up.`);
			break;
		}
	}
	if (light[0][1] < 0.02 && light[0][2] < 0.02) { problems.push('The first frame is black. It is the thumbnail everywhere: start with something to look at.'); }
	else if (light[0][2] < 0.012) { problems.push('The first frame is one flat colour: it is the thumbnail, so give it a subject.'); }
	const flat = light.filter(([, , wide]) => wide < 0.006);
	if (flat.length > rate * 0.4) { problems.push(`Nothing is on screen around ${s(flat[0][0])} (${(flat.length / rate).toFixed(1)}s in all).`); }

	const sizes = change.map(([, value]) => value).sort((a, b) => a - b);
	const middle = sizes[Math.floor(sizes.length / 2)] || 1e-6;
	const cuts = change.filter(([, value], i) => value > 0.1 && value > middle * 6 && value > 2.2 * Math.max(change[i - 1]?.[1] ?? 0, change[i + 1]?.[1] ?? 0));
	facts.push(cuts.length ? `Hard cuts at ${cuts.slice(0, 14).map(([t]) => s(t)).join(', ')}. One you did not mean is a jump.` : 'No hard cuts.');
	const stills = [];
	for (const [t, value] of change) {
		const tail = stills[stills.length - 1];
		if (value > 0.0009) { continue; }
		if (tail && t - tail[1] < 1.5 / rate + 0.001) { tail[1] = t; } else { stills.push([t, t]); }
	}
	const frozen = stills.filter(([from, to]) => to - from > 2.5);
	if (frozen.length) { problems.push(`Nothing at all moves ${frozen.slice(0, 4).map(([from, to]) => `${s(from)} to ${s(to)}`).join(', ')}: a frozen picture reads as a stalled video. Keep one slow thing alive.`); }
	const fast = change.filter(([, value]) => value > 0.02).length / Math.max(1, change.length);
	const slow = sizes[Math.floor(sizes.length * 0.25)] || 1e-6, quick = sizes[Math.floor(sizes.length * 0.98)] || 1e-6;
	// A camera that travels all through one shot is meant to be even.
	if (quick / slow < 3 && about.duration > 3 && (fast < 0.9 || cuts.length)) { problems.push('Everything moves at one speed, so nothing stands out. Give the main moments a fast part (6 to 12 frames), then let them settle and hold.'); }
	facts.push(`Movement: ${Math.round(fast * 100)}% fast; the quick parts are ${(quick / slow).toFixed(1)} times the calm ones. Fastest at ${s([...change].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0)}.`);
	if (about.loop) {
		const seam = apart(last, first);
		if (seam > Math.max(0.012, middle * 4)) { problems.push(`The loop shows its seam: the last frame differs from the first ${(seam / middle).toFixed(0)} times more than neighbouring frames do.`); } else { facts.push('The loop closes.'); }
	}

	const least = about.height > about.width ? about.width * 0.03 : about.height * 0.022;
	for (const [text, word] of words) {
		const count = text.trim().split(/\s+/).length, shown = word.to - word.from + 1 / rate, need = 0.25 + count * 0.17;
		const name = `"${text.trim().slice(0, 48)}"`;
		if (shown < need) { problems.push(`${name} can be read for ${shown.toFixed(1)}s and needs about ${need.toFixed(1)}s (${s(word.from)}).`); }
		if (word.size < least) { problems.push(`${name} is ${Math.round(word.size)}px tall type: on a phone it disappears. ${Math.round(least)}px is the least here.`); }
		if (word.faint > 0.25) { problems.push(`${name} is hard to read from ${s(word.faintAt)}: ${word.least.toFixed(1)}:1 against what is behind it (3:1 is the least). Move the light, darken the ground there, or change the colour of the type.`); }
		if (word.out > 0.35) { problems.push(`${name} touches or leaves the edge of the frame around ${s(word.from)}.`); }
	}
	// Text nobody wrote on purpose gives a film away faster than anything else in it.
	const copy = [...new Set([...(stageOf()?.layers ?? []).map(layer => layer.copy || layer.text || ''), about.direct ? '' : document.body.innerText])].join('\n');
	const filler = copy.match(FILLER);
	if (filler) { problems.push(`Filler text on screen: ${[...new Set(filler.map(text => text.toLowerCase()))].slice(0, 6).map(text => `"${text}"`).join(', ')}. Write what the real product would say, with names, amounts and dates that belong together.`); }
	const dark = light.reduce((sum, [, value]) => sum + value, 0) / light.length;
	facts.push(`Average brightness ${Math.round(dark * 100)}%${dark < 0.05 ? ' (very dark: check it on a phone in daylight)' : ''}.`);

	if (about.sound) {
		const sound = await mix(film());
		facts.push(`Sound: ${sound.loudness.toFixed(1)} LUFS, peak ${sound.peak.toFixed(1)} dB, ${sound.events.length} sounds.`);
		if (sound.loudness < -40) { problems.push('The score is silent, or nearly.'); }
		const quiet = sound.silences.filter(([from, to]) => to - from > 2);
		if (quiet.length) { facts.push(`Silent ${quiet.slice(0, 4).map(([from, to]) => `${s(from)} to ${s(to)}`).join(', ')}.`); }
		// Short notes at even distances: the melody of a phone, not of a film.
		const notes = sound.events.filter(event => event.name === 'note');
		for (let i = 0, run = 1; i + 2 < notes.length; i++) {
			const one = notes[i + 1].at - notes[i].at, two = notes[i + 2].at - notes[i + 1].at;
			run = one < 1 && Math.abs(one - two) < one * 0.12 ? run + 1 : 1;
			if (run >= 3) { problems.push(`Evenly repeated notes from ${s(notes[i - 1].at)}: it sounds like a ringtone. Take them out (impacts, air and one held chord are enough), or write a phrase: uneven lengths, rests, chords under it.`); break; }
		}
		// A cut or mark with a sound a few frames off feels like a fault nobody can name.
		const near = Object.entries(about.marks).filter(([, at]) => typeof at === 'number').map(([name, at]) => [name, at, Math.min(...sound.events.map(event => Math.abs(event.at - at)))]);
		const off = near.filter(([, , distance]) => distance > 0.03 && distance < 0.16);
		if (off.length) { problems.push(`Sounds that miss their mark: ${off.slice(0, 5).map(([name, at, distance]) => `${name} (${s(at)}) by ${Math.round(distance * about.fps)} frames`).join(', ')}.`); }
		const mute = near.filter(([, , distance]) => distance >= 0.16);
		if (mute.length) { facts.push(`Marks with no sound: ${mute.slice(0, 6).map(([name]) => name).join(', ')}.`); }
	} else if (about.film) {
		facts.push('No sound: add score(sound) unless it is meant to be silent.');
	}
	return { problems, facts, seconds: about.duration };
}

//#endregion
//#region Playing a scene

const CODES = { ' ': 'Space', w: 'KeyW', a: 'KeyA', s: 'KeyS', d: 'KeyD' };

/** Runs a scene or game in real time, does what the script says, and returns pictures and speed. */
export async function play({ script = [], seconds = 4 }) {
	await volt.ready();
	const shots = [], frames = [];
	const end = Math.max(seconds, ...script.map(step => step.at ?? 0)) * 1000;
	const steps = script.map(step => ({ ...step })).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
	const canvas = film()?.canvas ?? [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
	const start = performance.now();
	let last = start;
	const key = (type, name) => {
		const code = CODES[name] ?? (name.length === 1 ? `Key${name.toUpperCase()}` : name);
		// Older libraries (reveal.js among them) read the key's number, not its name.
		const number = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Space: 32, Enter: 13, Escape: 27, Tab: 9, Backspace: 8, PageUp: 33, PageDown: 34, Home: 36, End: 35 }[name] ?? (name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0);
		const event = new KeyboardEvent(type, { key: name.startsWith('Key') ? name.slice(3).toLowerCase() : name === 'Space' ? ' ' : name, code, keyCode: number, which: number, bubbles: true, cancelable: true });
		(document.activeElement ?? document.body).dispatchEvent(event);
	};
	const mouse = (type, step) => {
		const box = (canvas ?? document.body).getBoundingClientRect();
		const [x, y] = step.to ?? [0.5, 0.5];
		const init = { clientX: box.left + x * box.width, clientY: box.top + y * box.height, movementX: step.by?.[0] ?? 0, movementY: step.by?.[1] ?? 0, button: 0, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse' };
		const target = document.elementFromPoint(init.clientX, init.clientY) ?? canvas ?? document.body;
		target.dispatchEvent(new PointerEvent(`pointer${type}`, init));
		target.dispatchEvent(new MouseEvent(`mouse${type}`, init));
	};
	await new Promise(resolve => {
		const tick = now => {
			frames.push(now - last);
			last = now;
			while (steps.length && (steps[0].at ?? 0) * 1000 <= now - start) {
				const step = steps.shift();
				if (step.down) { key('keydown', step.down); }
				if (step.up) { key('keyup', step.up); }
				if (step.press) { key('keydown', step.press); volt.real.timeout(() => key('keyup', step.press), 80); }
				if (step.move) { mouse('move', { to: step.move, by: step.by }); }
				if (step.click) { mouse('move', { to: step.click }); mouse('down', { to: step.click }); mouse('up', { to: step.click }); (document.elementFromPoint(...((box) => [box.left + step.click[0] * box.width, box.top + step.click[1] * box.height])((canvas ?? document.body).getBoundingClientRect())) ?? document.body).click?.(); }
				if (step.shot) { shots.push(now - start); }
			}
			if (volt.wantShot === undefined && shots.length > (volt.taken ?? 0)) { volt.wantShot = shots[volt.taken ?? 0] / 1000; }
			if (now - start >= end && !steps.length && shots.length === (volt.taken ?? 0)) { resolve(); } else { requestAnimationFrame(tick); }
		};
		requestAnimationFrame(tick);
	});
	const steady = frames.slice(10).sort((a, b) => a - b);
	const at = share => steady[Math.min(steady.length - 1, Math.floor(steady.length * share))] ?? 0;
	return { frames: frames.length, middle: at(0.5), slow: at(0.95), worst: at(0.995), errors: volt.errors, info: film()?.info?.() ?? window.__info?.() };
}

//#endregion

export { measure };
